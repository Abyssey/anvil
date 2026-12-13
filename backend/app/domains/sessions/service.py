"""Application service owning session lifecycle, revert, steer, and stream dispatch."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import uuid
from collections import OrderedDict
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from pathlib import Path
from typing import Literal, cast

from backend.app.domains.agent import (
    AgentResumeRequest,
    AgentRunRequest,
    ArtifactStore,
    DeepAgentHarness,
    HarnessEvent,
    SideQuestionRequest,
)
from backend.app.domains.sessions import entities as e
from backend.app.domains.sessions.attachments import SessionAttachmentStore
from backend.app.domains.sessions.mention_context import build_mention_context
from backend.app.domains.sessions.repository import SessionRepository, append_session_message
from backend.app.domains.sessions.stream_orchestrator import (
    SessionStreamOrchestrator,
    format_qa_answer,
)
from backend.app.domains.sessions.worktree_lifecycle import SessionWorktreeLifecycle
from backend.app.domains.workspace import (
    GitWorktreeStore,
    Project,
    WorkspaceDiffResponse,
    WorkspaceInspector,
    WorktreeMergePreview,
)
from backend.app.shared import errors as err
from backend.app.shared.config import AppConfig
from backend.app.shared.llm_credentials import LLMCredentials
from backend.app.shared.logging import bind_log_context

logger = logging.getLogger(__name__)
_Q_DEC = frozenset({"answer", "skip"})
_A_DEC = frozenset({"approve", "approve_session", "revise", "deny"})
_QA_PFX = ("Q. ", "1. Q. ", "질문 건너뜀")
_MAX_REVIEW_DIFF_CHARS = 48_000


def _format_review_prompt(diff: WorkspaceDiffResponse, focus: str | None) -> str:
    sections: list[str] = []
    skipped: list[str] = []
    used = 0
    for f in diff.files:
        if f.status == "untracked":
            lines = (f.preview_content or "").splitlines()
            body = "\n".join(f"+{ln}" for ln in lines[:200])
            patch = f"--- /dev/null\n+++ b/{f.path}\n{body}"
        else:
            hunk_lines = [ln for h in f.hunks for ln in (h.header, *h.lines)]
            patch = "\n".join([f"--- a/{f.path}", f"+++ b/{f.path}", *hunk_lines])
        if used + len(patch) <= _MAX_REVIEW_DIFF_CHARS or not sections:
            sections.append(patch[:_MAX_REVIEW_DIFF_CHARS])
            used += min(len(patch), _MAX_REVIEW_DIFF_CHARS)
        else:
            skipped.append(f"- `{f.path}` ({f.status})")

    diff_block = "\n\n".join(sections)
    extra_files = (
        "\n\n### 지면 제한으로 diff가 생략된 추가 변경 파일 (필요 시 read_file / git diff로 확인)\n"
        + "\n".join(skipped)
        if skipped
        else ""
    )
    clean_focus = focus.strip() if isinstance(focus, str) and focus.strip() else ""
    focus_line = f"\n- **사용자 집중 리뷰 관점**: {clean_focus}" if clean_focus else ""
    return (
        "당신은 이 변경사항을 직접 작성하지 않은 **독립 시니어 코드 리뷰어"
        "(Read-only Ask 모드)**입니다.\n"
        "아래 현재 워크스페이스 변경사항(`git diff`)과 필요 시 프로젝트 파일을 직접 읽어 "
        "엄격하고 객관적으로 리뷰하세요.\n\n"
        "리뷰 기준:\n"
        "- 버그, 엣지 케이스, 회귀 위험, 보안/권한 누수, 동시성·상태 불일치\n"
        "- 아키텍처 경계 위반, 과도한 추상화/중복, 불필요한 복잡도\n"
        "- 누락된 테스트나 검증 포인트"
        f"{focus_line}\n\n"
        "출력 형식:\n"
        "- 핵심 위험도별 (`Critical` / `Warning` / `Suggestion`)로 파일 경로와 "
        "구체적 수정 방향을 정리하세요.\n"
        "- 근거 없이 추측하지 말고 실제 읽은 코드/diff만 근거로 제시하세요.\n\n"
        f"```diff\n{diff_block}\n```{extra_files}"
    )


def _active_context_messages(msgs: list[e.ChatMessage]) -> list[e.ChatMessage]:
    for idx in range(len(msgs) - 1, -1, -1):
        if msgs[idx].compaction is not None:
            return msgs[idx:]
    return msgs


def _latest_root_step_tokens(msgs: list[e.ChatMessage]) -> int | None:
    for m in reversed(msgs):
        if m.trace is None:
            continue
        for st in reversed(m.trace.steps):
            if st.subagent is None and st.input_tokens > 0:
                return st.input_tokens + st.output_tokens
    return None


def _uid() -> str:
    return uuid.uuid4().hex[:12]


class SessionService:
    """Manage chat sessions, message history, turn revert, steering, and SSE runs."""

    def __init__(
        self,
        *,
        config: AppConfig,
        repo: SessionRepository,
        artifact_store: ArtifactStore,
        workspace_inspector: WorkspaceInspector,
        harness: DeepAgentHarness,
        resolve_project: Callable[[str | None, str | None], Awaitable[Project]],
        worktree_store: GitWorktreeStore | None = None,
    ) -> None:
        self._config, self._repo, self._harness = config, repo, harness
        self._artifact_store, self._workspace_inspector = artifact_store, workspace_inspector
        self._attachment_store = SessionAttachmentStore(config.attachments_root)
        self._worktree_store = worktree_store or GitWorktreeStore(config.worktrees_root)
        self._resolve_project = resolve_project
        self._active_runs: set[str] = set()
        self._session_locks: OrderedDict[str, asyncio.Lock] = OrderedDict()
        self._orchestrator = SessionStreamOrchestrator(
            repo=repo, harness=harness, sync_walkthrough=self._sync_walkthrough
        )
        self._worktree_lifecycle = SessionWorktreeLifecycle(
            repo=repo,
            worktree_store=self._worktree_store,
            default_workspace_path=config.default_workspace_path,
            guard_idle=self._guard_idle,
        )

    def _get_session_lock(self, session_id: str) -> asyncio.Lock:
        if session_id in self._session_locks:
            self._session_locks.move_to_end(session_id)
            return self._session_locks[session_id]
        lock = asyncio.Lock()
        self._session_locks[session_id] = lock
        max_cached = self._config.max_cached_sessions
        if len(self._session_locks) > max_cached:
            for oldest_id in list(self._session_locks):
                if len(self._session_locks) <= max_cached:
                    break
                candidate = self._session_locks[oldest_id]
                if (
                    oldest_id != session_id
                    and oldest_id not in self._active_runs
                    and not candidate.locked()
                ):
                    self._session_locks.pop(oldest_id, None)
        return lock

    def _guard_idle(
        self, session_id: str, message: str = "Session is already actively streaming."
    ) -> None:
        if session_id in self._active_runs:
            raise err.DomainError(message, 409, "SESSION_RUNNING")

    async def _patch(self, session: e.Session, **changes: object) -> e.Session:
        return cast(e.Session, await self._repo.patch_session(session, **changes))

    async def _purge_non_worktree_storage(self, session_id: str) -> None:
        self._session_locks.pop(session_id, None)
        await asyncio.to_thread(self._artifact_store.delete_session_artifacts, session_id)
        await asyncio.to_thread(self._attachment_store.delete_session_attachments, session_id)
        await self._harness.delete_thread(session_id)

    async def purge_session_storage(
        self, session_id: str, *, discard_worktree: bool = False
    ) -> None:
        """Delete session artifacts, checkpoints, and clean/discarded worktrees."""
        await self._purge_non_worktree_storage(session_id)
        policy = "discard" if discard_worktree else "keep_if_dirty"
        await self._worktree_lifecycle.cleanup_default_path(session_id, policy=policy)

    async def purge_project_sessions(
        self, project_id: str, discard_worktree: bool = False
    ) -> None:
        """Clean up worktrees, artifacts, checkpoints, and DB rows for all project sessions."""
        policy = "discard" if discard_worktree else "keep_if_dirty"
        for session in await self._repo.list_sessions_for_project(project_id):
            await self._worktree_lifecycle.cleanup_for_session(session, policy=policy)
            await self._repo.delete_session(session.id)
            await self._purge_non_worktree_storage(session.id)

    async def assert_project_idle(self, project_id: str) -> None:
        """Raise 409 if any session belonging to *project_id* is actively streaming."""
        sessions = await self._repo.list_sessions_for_project(project_id)
        if any(session.id in self._active_runs for session in sessions):
            raise err.DomainError("Cannot delete project while streaming.", 409, "SESSION_RUNNING")

    async def _sync_walkthrough(self, session_id: str, workspace_path: str) -> None:
        diff = await self._workspace_inspector.get_diff(workspace_path)
        await asyncio.to_thread(
            self._artifact_store.sync_walkthrough, session_id, diff.files, git_head=diff.git_head
        )

    async def recover_interrupted_runs(self) -> int:
        cnt = 0
        for s in await self._repo.list_sessions():
            if s.status == e.SessionStatus.RUNNING and s.id not in self._active_runs:
                await self._patch(s, status=e.SessionStatus.IDLE, pending_interrupt=None)
                cnt += 1
        if cnt:
            logger.info(
                "session.recovered_stale_runs",
                extra={"event": "session.recovered_stale_runs", "count": cnt},
            )
        return cnt

    async def prune_orphaned_storage(self) -> int:
        valid_ids = {session.id for session in await self._repo.list_sessions()}
        active_ids = set(self._active_runs)
        ckpt_dirs = await asyncio.to_thread(self._harness.prune_orphaned_checkpoints, valid_ids)
        sql_ckpts = await self._harness.prune_orphaned_sqlite_checkpoints(valid_ids)
        att_dirs = await asyncio.to_thread(
            self._attachment_store.prune_orphaned_sessions,
            valid_ids,
            active_session_ids=active_ids,
        )
        art_dirs = await asyncio.to_thread(
            self._artifact_store.prune_orphaned_sessions,
            valid_ids,
            active_session_ids=active_ids,
        )
        return ckpt_dirs + sql_ckpts + att_dirs + art_dirs

    async def list_sessions(self) -> list[e.Session]:
        return await self._repo.list_sessions()

    async def get_session(self, session_id: str) -> e.Session:
        return await self._repo.get_session(session_id)

    async def get_session_workspace(self, session_id: str) -> Path:
        session = await self._repo.get_session(session_id)
        return Path(session.workspace_path).expanduser().resolve()

    async def get_session_detail(
        self, session_id: str, *, limit: int = 20
    ) -> tuple[e.Session, list[e.ChatMessage], bool]:
        session = await self._repo.get_session(session_id)
        msgs, has_more = await self._repo.list_messages_page(session_id, limit=limit)
        return session, msgs, has_more

    async def list_messages_page(
        self, session_id: str, *, before_id: str | None = None, limit: int = 20
    ) -> tuple[list[e.ChatMessage], bool]:
        return await self._repo.list_messages_page(session_id, before_id=before_id, limit=limit)

    async def create_session(
        self, *, project_id: str | None = None, workspace_path: str | None = None,
        mode: e.RunMode = e.RunMode.APPROVE, title: str = "New Session",
    ) -> e.Session:
        ws = workspace_path or str(self._config.default_workspace_path)
        proj = await self._resolve_project(project_id, ws)
        t = title.strip() or "New Session"
        s = e.Session(id=_uid(), project_id=proj.id, title=t, workspace_path=proj.path, mode=mode)
        return await self._repo.create_session(s)

    async def update_session(
        self, session_id: str, *, title: str | None = None,
        workspace_path: str | None = None, mode: e.RunMode | None = None,
        is_pinned: bool | None = None,
    ) -> e.Session:
        s = await self._repo.get_session(session_id)
        if workspace_path is not None:
            cur = str(Path(s.workspace_path).expanduser().resolve())
            req = str(Path(workspace_path).expanduser().resolve())
            if req != cur:
                det: dict[str, object] = {
                    "session_id": session_id,
                    "current_workspace_path": cur, "requested_workspace_path": req,
                }
                raise err.DomainError("Workspace immutable.", 400, "SESSION_PROJECT_IMMUTABLE", det)
        if mode is not None and mode != s.mode:
            self._guard_idle(s.id, "Cannot change mode while streaming.")
            if s.pending_interrupt is not None:
                raise err.DomainError("Resolve pending interrupt first.", 409, "INTERRUPT_PENDING")
        changes: dict[str, object] = {}
        if title is not None:
            clean_title = title.strip()
            if not clean_title:
                raise err.DomainError(
                    "Session title cannot be empty.", 422, "INVALID_SESSION_TITLE"
                )
            if len(clean_title) > 120:
                raise err.DomainError(
                    "Session title must be 120 characters or fewer.",
                    422,
                    "INVALID_SESSION_TITLE",
                )
            changes["title"] = clean_title
        if mode is not None:
            changes["mode"] = mode
        if is_pinned is not None:
            changes["is_pinned"] = is_pinned
        if not changes:
            return s
        return await self._patch(s, **changes)

    async def enable_worktree(self, session_id: str) -> e.Session:
        """Convert an empty local session into an isolated Git worktree session."""
        async with self._get_session_lock(session_id):
            return await self._worktree_lifecycle.enable(session_id)

    async def disable_worktree(self, session_id: str) -> e.Session:
        """Revert an empty worktree session back to the local workspace checkout."""
        async with self._get_session_lock(session_id):
            return await self._worktree_lifecycle.disable(session_id)

    async def preview_worktree_merge(self, session_id: str) -> WorktreeMergePreview:
        """Preview diff summary and zero-touch conflicts before merging a worktree."""
        async with self._get_session_lock(session_id):
            return await self._worktree_lifecycle.preview_merge(session_id)

    async def merge_worktree(
        self,
        session_id: str,
        *,
        strategy: Literal["squash", "merge"] = "squash",
        commit_message: str = "",
        cleanup: bool = True,
    ) -> e.WorktreeMergeSessionResult:
        """Acquire both workspace leases, commit/merge worktree into base branch, and update DB."""
        async with self._get_session_lock(session_id):
            session = await self._repo.get_session(session_id)
            paths = [session.workspace_path]
            if session.source_workspace_path:
                paths.append(session.source_workspace_path)
            for ws_path in paths:
                blocker = self._harness.try_acquire_workspace(ws_path, session.id)
                if blocker is not None:
                    await asyncio.shield(self._harness.release_workspace(session.id))
                    raise err.DomainError(
                        "다른 세션이 해당 워크스페이스를 수정 중입니다. 완료 후 병합해주세요.",
                        409,
                        "WORKSPACE_BUSY",
                        {"workspace_path": ws_path, "blocking_session_id": blocker},
                    )
            try:
                result = await self._worktree_lifecycle.merge(
                    session_id,
                    strategy=strategy,
                    commit_message=commit_message,
                    cleanup=cleanup,
                )
                if cleanup:
                    await self._sync_walkthrough(result.session.id, result.session.workspace_path)
                return result
            finally:
                await asyncio.shield(self._harness.release_workspace(session.id))

    async def delete_session(
        self, session_id: str, *, worktree: Literal["keep", "remove"] | None = None
    ) -> None:
        self._guard_idle(session_id, "Cannot delete session while streaming.")
        async with self._get_session_lock(session_id):
            session = await self._repo.get_session(session_id)
            keep_worktree = await self._worktree_lifecycle.prepare_delete(
                session, worktree_choice=worktree
            )
            await self._repo.delete_session(session_id)
            if keep_worktree:
                await self._purge_non_worktree_storage(session_id)
            else:
                await self.purge_session_storage(
                    session_id, discard_worktree=(worktree == "remove")
                )

    async def revert_from_message(self, session_id: str, message_id: str) -> e.RevertSessionResult:
        async with self._get_session_lock(session_id):
            s = await self._repo.get_session(session_id)
            if s.status == e.SessionStatus.RUNNING or s.id in self._active_runs:
                raise err.DomainError("Cannot revert while streaming.", 409, "SESSION_RUNNING")
            if (blocker := self._harness.try_acquire_workspace(s.workspace_path, s.id)) is not None:
                blocker_title = str(blocker)
                with contextlib.suppress(err.DomainError):
                    blocker_title = (await self._repo.get_session(str(blocker))).title
                raise err.DomainError(
                    f"같은 프로젝트 폴더에서 다른 세션('{blocker_title}')이 "
                    "파일을 수정 중입니다. 완료 후 다시 되돌리기를 실행해주세요.",
                    409,
                    "WORKSPACE_BUSY",
                    {"workspace_path": s.workspace_path, "blocking_session_id": blocker},
                )
            try:
                msgs = await self._repo.list_messages(session_id)
                idx_gen = (i for i, m in enumerate(msgs) if m.id == message_id)
                if (s_idx := next(idx_gen, None)) is None:
                    raise err.DomainError(
                        f"Message '{message_id}' missing.", 404, "MESSAGE_NOT_FOUND"
                    )
                if msgs[s_idx].role == "assistant":
                    while s_idx > 0:
                        s_idx -= 1
                        m = msgs[s_idx]
                        if m.role != "assistant" and not (m.content.startswith(_QA_PFX) and s_idx):
                            break
                rem = msgs[s_idx:]
                rewound = next(
                    (
                        m.content
                        for m in rem
                        if m.role == "user" and not m.content.startswith(_QA_PFX)
                    ),
                    rem[0].content if rem and rem[0].role == "user" else None,
                )
                cids = [m.checkpoint_id for m in reversed(rem) if m.checkpoint_id is not None]
                rev = await self._harness.revert_checkpoints(s.id, Path(s.workspace_path), cids)
                await self._repo.truncate_messages_from(s.id, msgs[s_idx].id)
                upd = await self._patch(s, status=e.SessionStatus.IDLE, pending_interrupt=None)
                await self._sync_walkthrough(s.id, s.workspace_path)
                p_msgs, more = await self._repo.list_messages_page(s.id, limit=20)
                logger.info("session.reverted", extra={
                    "event": "session.reverted", "session_id": s.id,
                    "from_message_id": msgs[s_idx].id, "reverted_file_count": len(rev),
                })
                return e.RevertSessionResult(
                    session=upd, messages=p_msgs, has_more_messages=more,
                    reverted_files=rev, rewound_user_prompt=rewound,
                )
            finally:
                await asyncio.shield(self._harness.release_workspace(s.id))

    async def compact_session(
        self, session_id: str, *, creds: LLMCredentials, focus: str | None = None
    ) -> e.CompactSessionResult:
        async with self._get_session_lock(session_id):
            s = await self._repo.get_session(session_id)
            if s.status == e.SessionStatus.RUNNING or s.id in self._active_runs:
                raise err.DomainError("Cannot compact while streaming.", 409, "SESSION_RUNNING")
            if s.pending_interrupt is not None:
                raise err.DomainError("Resolve pending interrupt first.", 409, "INTERRUPT_PENDING")
            all_msgs = await self._repo.list_messages(session_id)
            active = _active_context_messages(all_msgs)
            if not any(m.compaction is None and m.content.strip() for m in active):
                raise err.DomainError(
                    "No conversation history to compact yet.", 400, "NOTHING_TO_COMPACT"
                )
            transcript = [(m.role, m.content) for m in active if m.content.strip()]
            before_hint = _latest_root_step_tokens(active) or (
                active[0].compaction.after_tokens if active and active[0].compaction else None
            )
            outcome = await self._harness.compact_session(
                session_id=s.id, creds=creds, transcript=transcript,
                focus=focus, before_tokens_hint=before_hint,
            )
            meta = e.CompactionMetadata(
                before_tokens=outcome.before_tokens, after_tokens=outcome.after_tokens,
                compacted_messages=outcome.compacted_messages, focus=outcome.focus,
            )
            summary_msg = await append_session_message(
                self._repo, s.id, "assistant", outcome.summary, compaction=meta,
            )
            upd = await self._patch(s, status=e.SessionStatus.IDLE, pending_interrupt=None)
            logger.info("session.compacted", extra={
                "event": "session.compacted", "session_id": s.id,
                "before_tokens": outcome.before_tokens, "after_tokens": outcome.after_tokens,
                "compacted_messages": outcome.compacted_messages,
            })
            return e.CompactSessionResult(
                session=upd, summary_message=summary_msg, before_tokens=outcome.before_tokens,
                after_tokens=outcome.after_tokens, compacted_messages=outcome.compacted_messages,
                focus=outcome.focus,
            )

    async def validate_stream_start(
        self,
        session_id: str,
        *,
        mode: e.RunMode | None = None,
        attachment_ids: Sequence[str] | None = None,
    ) -> e.Session:
        s = await self._repo.get_session(session_id)
        self._guard_idle(s.id)
        if attachment_ids:
            await asyncio.to_thread(
                self._attachment_store.validate_attachments, s.id, attachment_ids
            )
        return s

    async def validate_resume(self, session_id: str, decision: str) -> e.Session:
        s = await self._repo.get_session(session_id)
        self._guard_idle(s.id)
        if (p := s.pending_interrupt) is None:
            raise err.InvalidInterruptResumeError()
        if p.kind == "user_question" and decision not in _Q_DEC:
            raise err.InvalidInterruptResumeError("Question requires 'answer' or 'skip'.")
        if p.kind != "user_question" and decision not in _A_DEC:
            raise err.InvalidInterruptResumeError(
                "Requires 'approve', 'approve_session', 'revise', or 'deny'."
            )
        return s

    async def steer_session(
        self, session_id: str, content: str, *, pinned_skills: list[str] | None = None
    ) -> e.SteerSessionResult:
        s = await self._repo.get_session(session_id)
        if not (cleaned := content.strip()):
            raise err.DomainError("Steering content must not be empty.", 400, "EMPTY_MESSAGE")
        if s.id not in self._active_runs or (
            st := self._harness.enqueue_steer(s.id, cleaned, pinned_skills=pinned_skills)
        ) is None:
            raise err.DomainError("Session is not actively streaming.", 409, "SESSION_NOT_RUNNING")
        sid = str(getattr(st, "id", "") or _uid())
        logger.info(
            "session.steered",
            extra={"event": "session.steered", "session_id": s.id, "steer_id": sid},
        )
        return e.SteerSessionResult(accepted=True, steer_id=sid, session_id=s.id)

    async def _execute_sse(
        self, validate: Callable[[], Awaitable[e.Session]], creds: LLMCredentials,
        prepare: Callable[[e.Session], Awaitable[tuple[e.Session, AsyncIterator[HarnessEvent]]]],
    ) -> AsyncIterator[e.StreamEvent]:
        s = await validate()
        self._guard_idle(s.id)
        self._active_runs.add(s.id)
        try:
            upd, raw = await prepare(s)
            with bind_log_context(session_id=upd.id, mode=upd.mode.value, secrets=(creds.api_key,)):
                async with contextlib.aclosing(
                    self._orchestrator.run_stream(upd, raw, creds.model)
                ) as gen:
                    async for ev in gen:
                        yield ev
        finally:
            self._active_runs.discard(s.id)

    def stream_message(
        self,
        *,
        session_id: str,
        content: str,
        mode: e.RunMode | None,
        creds: LLMCredentials,
        pinned_skills: list[str] | None = None,
        attachment_ids: list[str] | None = None,
        mentioned_paths: list[str] | None = None,
        review_source_session_id: str | None = None,
    ) -> AsyncIterator[e.StreamEvent]:
        async def _prep(s: e.Session) -> tuple[e.Session, AsyncIterator[HarnessEvent]]:
            att_records, image_data_urls, att_text_ctx = (
                await asyncio.to_thread(
                    self._attachment_store.load_attachments_bundle, s.id, attachment_ids
                )
                if attachment_ids
                else ([], [], "")
            )
            accepted_mentions, mention_ctx = (
                await asyncio.to_thread(
                    build_mention_context, Path(s.workspace_path), mentioned_paths
                )
                if mentioned_paths
                else ([], "")
            )
            referenced_context = "\n\n".join(
                part for part in (att_text_ctx, mention_ctx) if part.strip()
            )
            seeded = await self._harness.has_thread_checkpoint(s.id)
            msgs = [] if seeded else _active_context_messages(await self._repo.list_messages(s.id))
            prior = [
                (
                    "assistant" if m.compaction is not None else m.role,
                    (
                        f"[이전 대화 압축 요약]\n{m.content}"
                        if m.compaction is not None
                        else (
                            m.content
                            or (
                                "[Attached file]"
                                if any(a.kind == "text" for a in m.attachments)
                                else ("[Attached image]" if m.attachments else "")
                            )
                        )
                    ),
                )
                for m in msgs
                if m.content.strip() or m.attachments
            ]
            act, txt = mode or s.mode, content.strip()
            if txt:
                auto_title = txt.splitlines()[0][:60]
            elif att_records:
                pfx = "File" if att_records[0].kind == "text" else "Image"
                auto_title = f"{pfx}: {att_records[0].filename}"[:60]
            else:
                auto_title = s.title
            title = auto_title if s.title == "New Session" and auto_title else s.title
            clean_rev_src = (
                review_source_session_id.strip()
                if isinstance(review_source_session_id, str) and review_source_session_id.strip()
                else None
            )
            upd = await self._patch(
                s, title=title, mode=act, status=e.SessionStatus.RUNNING, pending_interrupt=None
            )
            await append_session_message(
                self._repo,
                s.id,
                "user",
                content,
                attachments=att_records,
                mentioned_paths=accepted_mentions,
                review_source_session_id=clean_rev_src,
            )
            return upd, self._harness.stream_run(
                AgentRunRequest(
                    session_id=s.id,
                    workspace_path=Path(s.workspace_path),
                    mode=act.value,
                    user_message=content,
                    creds=creds,
                    project_id=s.project_id or s.id,
                    pinned_skills=tuple(pinned_skills or ()),
                    prior_messages=tuple(prior),
                    image_data_urls=tuple(image_data_urls),
                    referenced_context=referenced_context,
                )
            )

        return self._execute_sse(
            lambda: self.validate_stream_start(
                session_id, mode=mode, attachment_ids=attachment_ids
            ),
            creds,
            _prep,
        )

    async def upload_attachment(
        self, session_id: str, filename: str, raw: bytes
    ) -> e.MessageAttachment:
        await self._repo.get_session(session_id)
        return await asyncio.to_thread(
            self._attachment_store.save_upload, session_id, filename, raw
        )

    async def resolve_attachment_file(
        self, session_id: str, attachment_id: str
    ) -> tuple[Path, str]:
        await self._repo.get_session(session_id)
        return await asyncio.to_thread(
            self._attachment_store.resolve_attachment, session_id, attachment_id
        )

    async def stream_btw(
        self,
        *,
        session_id: str,
        question: str,
        creds: LLMCredentials,
        mentioned_paths: list[str] | None = None,
    ) -> AsyncIterator[e.StreamEvent]:
        clean_q = question.strip()
        if not clean_q:
            raise err.DomainError("질문 내용을 입력해주세요.", 422, "EMPTY_MESSAGE")
        s = await self._repo.get_session(session_id)
        all_msgs = _active_context_messages(await self._repo.list_messages(s.id))
        transcript = [
            (
                "assistant" if m.compaction is not None else m.role,
                m.content
                or (
                    "[Attached file]"
                    if any(a.kind == "text" for a in m.attachments)
                    else ("[Attached image]" if m.attachments else "")
                ),
            )
            for m in all_msgs
            if m.content.strip() or m.attachments
        ]
        _, referenced_context = (
            await asyncio.to_thread(build_mention_context, Path(s.workspace_path), mentioned_paths)
            if mentioned_paths
            else ([], "")
        )
        ws_name = Path(s.workspace_path).name
        with bind_log_context(session_id=s.id, mode="btw", secrets=(creds.api_key,)):
            async for ev in self._harness.stream_side_question(
                SideQuestionRequest(
                    question=clean_q,
                    creds=creds,
                    transcript=transcript,
                    workspace_name=ws_name,
                    referenced_context=referenced_context,
                )
            ):
                yield e.StreamEvent(event=ev.event, data=dict(ev.data))

    async def fork_session(
        self,
        session_id: str,
        *,
        up_to_message_id: str | None = None,
        title: str | None = None,
    ) -> e.ForkSessionResult:
        s = await self._repo.get_session(session_id)
        all_msgs = await self._repo.list_messages(session_id)
        if up_to_message_id is not None:
            idx = next((i for i, m in enumerate(all_msgs) if m.id == up_to_message_id), None)
            if idx is None:
                raise err.DomainError(
                    f"Message '{up_to_message_id}' missing.", 404, "MESSAGE_NOT_FOUND"
                )
            sliced = all_msgs[: idx + 1]
        else:
            sliced = all_msgs

        target_ws = s.source_workspace_path or s.workspace_path
        proj = await self._resolve_project(s.project_id, target_ws)
        raw_title = title.strip() if isinstance(title, str) else ""
        clean_title = raw_title or f"{s.title[:96]} (Fork)"
        forked = e.Session(
            id=_uid(),
            project_id=proj.id,
            title=clean_title[:120],
            workspace_path=target_ws,
            workspace_kind="local",
            mode=s.mode,
        )
        await self._repo.create_session(forked)
        cloned_messages: list[e.ChatMessage] = []
        for msg in sliced:
            copied_atts = (
                await asyncio.to_thread(
                    self._attachment_store.copy_session_attachments,
                    s.id,
                    forked.id,
                    msg.attachments,
                )
                if msg.attachments
                else []
            )
            cloned_messages.append(
                msg.model_copy(
                    update={
                        "id": _uid(),
                        "session_id": forked.id,
                        "checkpoint_id": None,
                        "attachments": copied_atts,
                    }
                )
            )
        await self._repo.append_messages_batch(cloned_messages)
        page_msgs, more = await self._repo.list_messages_page(forked.id, limit=20)
        logger.info(
            "session.forked",
            extra={
                "event": "session.forked",
                "source_session_id": s.id,
                "forked_session_id": forked.id,
                "message_count": len(sliced),
            },
        )
        return e.ForkSessionResult(session=forked, messages=page_msgs, has_more_messages=more)

    async def create_review_session(
        self, session_id: str, *, focus: str | None = None
    ) -> e.ReviewSessionResult:
        s = await self._repo.get_session(session_id)
        diff = await self._workspace_inspector.get_diff(s.workspace_path)
        if not diff.files:
            raise err.DomainError(
                "리뷰할 변경 사항(git diff)이 없습니다.", 400, "NOTHING_TO_REVIEW"
            )
        base_ws = s.source_workspace_path or s.workspace_path
        proj = await self._resolve_project(s.project_id, base_ws)
        review_session = e.Session(
            id=_uid(),
            project_id=proj.id,
            title=f"Review: {s.title}"[:120],
            workspace_path=s.workspace_path,
            workspace_kind="local",
            mode=e.RunMode.ASK,
        )
        await self._repo.create_session(review_session)
        prompt = _format_review_prompt(diff, focus)
        logger.info(
            "session.review_created",
            extra={
                "event": "session.review_created",
                "source_session_id": s.id,
                "review_session_id": review_session.id,
                "dirty_file_count": len(diff.files),
            },
        )
        return e.ReviewSessionResult(
            session=review_session,
            source_session_id=s.id,
            review_prompt=prompt,
            dirty_file_count=len(diff.files),
        )

    def stream_resume(
        self, *, session_id: str, decision: str, feedback: str | None,
        creds: LLMCredentials, answers: list[e.QuestionAnswer] | None = None,
    ) -> AsyncIterator[e.StreamEvent]:
        async def _prep(s: e.Session) -> tuple[e.Session, AsyncIterator[HarnessEvent]]:
            assert s.pending_interrupt is not None
            ans = list(answers or [])
            if s.pending_interrupt.kind == "user_question":
                await append_session_message(
                    self._repo, s.id, "user",
                    format_qa_answer(s.pending_interrupt.questions, decision, ans, feedback),
                )
            promote_auto = (
                decision == "approve_session"
                and s.pending_interrupt.kind
                in {"file_approval", "shell_approval", "mcp_tool_approval"}
            )
            patch_fields: dict[str, object] = {
                "status": e.SessionStatus.RUNNING,
                "pending_interrupt": None,
                **({"mode": e.RunMode.AUTO} if promote_auto else {}),
            }
            upd = await self._patch(s, **patch_fields)
            return upd, self._harness.stream_resume(
                AgentResumeRequest(
                    session_id=s.id,
                    workspace_path=Path(s.workspace_path),
                    mode=s.mode.value,
                    decision=decision,
                    creds=creds,
                    feedback=feedback,
                    project_id=s.project_id or s.id,
                    answers=tuple(a.model_dump() for a in ans),
                )
            )

        return self._execute_sse(
            lambda: self.validate_resume(session_id, decision),
            creds,
            _prep,
        )
