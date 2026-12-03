"""Application service owning session lifecycle, revert, steer, and stream dispatch."""

from __future__ import annotations

import asyncio
import contextlib
import inspect
import logging
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Literal, cast

from backend.app.domains.agent.harness import DeepAgentHarness
from backend.app.domains.agent.stream_events import HarnessEvent
from backend.app.domains.artifacts.store import ArtifactStore
from backend.app.domains.projects.entities import Project
from backend.app.domains.sessions import entities as e
from backend.app.domains.sessions.repository import SessionRepository
from backend.app.domains.sessions.stream_orchestrator import (
    SessionStreamOrchestrator,
    format_qa_answer,
)
from backend.app.domains.workspace.inspector import WorkspaceInspector
from backend.app.shared import errors as err
from backend.app.shared.config import AppConfig
from backend.app.shared.llm_credentials import LLMCredentials
from backend.app.shared.logging import bind_log_context

logger = logging.getLogger(__name__)
_Q_DEC, _A_DEC = frozenset({"answer", "skip"}), frozenset({"approve", "revise", "deny"})
_QA_PFX = ("Q. ", "1. Q. ", "질문 건너뜀")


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
        on_delete_session_thread: Callable[[str], Awaitable[None]] | None = None,
    ) -> None:
        self._config, self._repo, self._harness = config, repo, harness
        self._artifact_store, self._workspace_inspector = artifact_store, workspace_inspector
        self._resolve_project = resolve_project
        self._delete_thread = on_delete_session_thread or harness.delete_thread
        self._active_runs: set[str] = set()
        self._session_locks: dict[str, asyncio.Lock] = {}
        self._orchestrator = SessionStreamOrchestrator(
            repo=repo, harness=harness, sync_walkthrough=self._sync_walkthrough
        )

    def _guard_idle(self, sid: str, msg: str = "Session is already actively streaming.") -> None:
        if sid in self._active_runs:
            raise err.DomainError(msg, 409, "SESSION_RUNNING")

    async def _patch(self, s: e.Session, **changes: object) -> e.Session:
        return cast(e.Session, await self._repo.patch_session(s, **changes))

    async def _append_msg(
        self, sid: str, role: Literal["user", "assistant"], txt: str, **kw: object
    ) -> e.ChatMessage:
        m = e.ChatMessage(id=_uid(), session_id=sid, role=role, content=txt, **kw)  # type: ignore[arg-type]
        return await self._repo.append_message(m)

    async def purge_session_storage(self, sid: str) -> None:
        """Delete session-scoped artifacts and LangGraph checkpoint threads."""
        self._session_locks.pop(sid, None)
        await asyncio.to_thread(self._artifact_store.delete_session_artifacts, sid)
        await self._delete_thread(sid)

    async def assert_project_idle(self, project_id: str) -> None:
        """Raise 409 if any session belonging to *project_id* is actively streaming."""
        sessions = await self._repo.list_sessions_for_project(project_id)
        if any(s.id in self._active_runs for s in sessions):
            raise err.DomainError("Cannot delete project while streaming.", 409, "SESSION_RUNNING")

    async def _sync_walkthrough(self, sid: str, ws_path: str) -> None:
        diff = await self._workspace_inspector.get_diff(ws_path)
        self._artifact_store.sync_walkthrough(sid, diff.files, git_head=diff.git_head)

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
        mode: e.RunMode = e.RunMode.ASK, title: str = "New Session",
    ) -> e.Session:
        ws = workspace_path or str(self._config.default_workspace_path)
        proj = await self._resolve_project(project_id, ws)
        t = title.strip() or "New Session"
        s = e.Session(id=_uid(), project_id=proj.id, title=t, workspace_path=proj.path, mode=mode)
        return await self._repo.create_session(s)

    async def update_session(
        self, session_id: str, *, title: str | None = None,
        workspace_path: str | None = None, mode: e.RunMode | None = None,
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
        nt = title.strip() if title and title.strip() else s.title
        return await self._patch(s, title=nt, mode=mode or s.mode)

    async def delete_session(self, session_id: str) -> None:
        self._guard_idle(session_id, "Cannot delete session while streaming.")
        async with self._session_locks.setdefault(session_id, asyncio.Lock()):
            await self._repo.delete_session(session_id)
            await self.purge_session_storage(session_id)

    async def revert_from_message(self, session_id: str, message_id: str) -> e.RevertSessionResult:
        async with self._session_locks.setdefault(session_id, asyncio.Lock()):
            s = await self._repo.get_session(session_id)
            if s.status == e.SessionStatus.RUNNING or s.id in self._active_runs:
                raise err.DomainError("Cannot revert while streaming.", 409, "SESSION_RUNNING")
            msgs = await self._repo.list_messages(session_id)
            if (s_idx := next((i for i, m in enumerate(msgs) if m.id == message_id), None)) is None:
                raise err.DomainError(f"Message '{message_id}' missing.", 404, "MESSAGE_NOT_FOUND")
            if msgs[s_idx].role == "assistant":
                while s_idx > 0:
                    s_idx -= 1
                    m = msgs[s_idx]
                    if m.role != "assistant" and not (m.content.startswith(_QA_PFX) and s_idx):
                        break
            rem = msgs[s_idx:]
            rewound = next(
                (m.content for m in rem if m.role == "user" and not m.content.startswith(_QA_PFX)),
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

    async def compact_session(
        self, session_id: str, *, creds: LLMCredentials, focus: str | None = None
    ) -> e.CompactSessionResult:
        async with self._session_locks.setdefault(session_id, asyncio.Lock()):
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
            summary_msg = await self._append_msg(
                s.id, "assistant", outcome.summary, compaction=meta,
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

    async def validate_stream_start(self, session_id: str) -> e.Session:
        s = await self._repo.get_session(session_id)
        self._guard_idle(s.id)
        return s

    async def validate_resume(self, session_id: str, decision: str) -> e.Session:
        s = await self._repo.get_session(session_id)
        self._guard_idle(s.id)
        if (p := s.pending_interrupt) is None:
            raise err.InvalidInterruptResumeError()
        if p.kind == "user_question" and decision not in _Q_DEC:
            raise err.InvalidInterruptResumeError("Question requires 'answer' or 'skip'.")
        if p.kind != "user_question" and decision not in _A_DEC:
            raise err.InvalidInterruptResumeError("Requires 'approve', 'revise', or 'deny'.")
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
        self, *, session_id: str, content: str, mode: e.RunMode | None,
        creds: LLMCredentials, pinned_skills: list[str] | None = None,
    ) -> AsyncIterator[e.StreamEvent]:
        async def _prep(s: e.Session) -> tuple[e.Session, AsyncIterator[HarnessEvent]]:
            seeded = await self._harness.has_thread_checkpoint(s.id)
            msgs = [] if seeded else _active_context_messages(await self._repo.list_messages(s.id))
            prior = [
                (
                    "assistant" if m.compaction is not None else m.role,
                    (
                        f"[이전 대화 압축 요약]\n{m.content}"
                        if m.compaction is not None
                        else m.content
                    ),
                )
                for m in msgs
            ]
            act, txt = mode or s.mode, content.strip()
            title = txt.splitlines()[0][:60] if s.title == "New Session" and txt else s.title
            upd = await self._patch(
                s, title=title, mode=act, status=e.SessionStatus.RUNNING, pending_interrupt=None
            )
            await self._append_msg(s.id, "user", content)
            has_p = "prior_messages" in inspect.signature(self._harness.stream_run).parameters
            kw = {"prior_messages": prior} if prior and has_p else {}
            return upd, self._harness.stream_run(
                session_id=s.id, workspace_path=Path(s.workspace_path), mode=act.value,
                user_message=content, creds=creds, project_id=s.project_id or s.id,
                pinned_skills=pinned_skills, **kw,  # type: ignore[arg-type]
            )

        return self._execute_sse(lambda: self.validate_stream_start(session_id), creds, _prep)

    def stream_resume(
        self, *, session_id: str, decision: str, feedback: str | None,
        creds: LLMCredentials, answers: list[e.QuestionAnswer] | None = None,
    ) -> AsyncIterator[e.StreamEvent]:
        async def _prep(s: e.Session) -> tuple[e.Session, AsyncIterator[HarnessEvent]]:
            assert s.pending_interrupt is not None
            ans = list(answers or [])
            if s.pending_interrupt.kind == "user_question":
                await self._append_msg(
                    s.id, "user",
                    format_qa_answer(s.pending_interrupt.questions, decision, ans, feedback),
                )
            upd = await self._patch(s, status=e.SessionStatus.RUNNING, pending_interrupt=None)
            return upd, self._harness.stream_resume(
                session_id=s.id, workspace_path=Path(s.workspace_path), mode=s.mode.value,
                decision=decision, feedback=feedback, creds=creds, project_id=s.project_id or s.id,
                answers=[a.model_dump() for a in ans] if ans else None,
            )

        return self._execute_sse(lambda: self.validate_resume(session_id, decision), creds, _prep)
