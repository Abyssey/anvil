"""DeepAgents execution harness coordinating graph lifecycle, checkpoints, and HITL."""

from __future__ import annotations

import asyncio
import inspect
import logging
import uuid
from collections import OrderedDict
from collections.abc import AsyncIterator, Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import openai
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.types import Command

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.artifacts.entities import ArtifactKind
from backend.app.domains.agent.artifacts.store import ArtifactStore
from backend.app.domains.agent.compaction import (
    CompactionOutcome,
    compact_conversation_history,
    estimate_message_content_tokens,
)
from backend.app.domains.agent.graph_cache import AgentGraphCache, open_checkpointer
from backend.app.domains.agent.mcp import McpConfigStore, McpToolRuntime
from backend.app.domains.agent.middleware import (
    artifact_workflow,
    loop_guard,
    steering_queue,
    subdir_agents,
    verification,
)
from backend.app.domains.agent.middleware import ui_quality as ui_quality_mw
from backend.app.domains.agent.model_adapter import ModelFactory
from backend.app.domains.agent.sandbox import git_evidence
from backend.app.domains.agent.sandbox.checkpoints import CheckpointCapture, TurnCheckpointStore
from backend.app.domains.agent.sandbox.cjk_guard import CjkAllowance, CjkStreamSanitizer
from backend.app.domains.agent.sandbox.file_read_state import FileReadTracker
from backend.app.domains.agent.sandbox.shell_guard import ShellGuard
from backend.app.domains.agent.sandbox.ui_quality import SystomicRunner
from backend.app.domains.agent.sandbox.workspace_lease import WorkspaceLeaseRegistry
from backend.app.domains.agent.stream_events import (
    HarnessEvent,
    RunStreamTracker,
    extract_chunk_events,
    extract_steered_entries,
)
from backend.app.shared import fs
from backend.app.shared.config import AppConfig
from backend.app.shared.errors import PathEscapeError
from backend.app.shared.llm_credentials import LLMCredentials

__all__ = [
    "AgentResumeRequest",
    "AgentRunRequest",
    "DeepAgentHarness",
    "SideQuestionRequest",
    "open_checkpointer",
]

logger = logging.getLogger(__name__)
_BTW_MAX_MESSAGES = 20
_BTW_MAX_CHARS = 24_000
_VISION_ERROR_TOKENS = (
    "image",
    "vision",
    "multimodal",
    "image_url",
    "content array",
    "content must be a string",
    "expected a string",
)
_VISION_UNSUPPORTED_MSG = (
    "현재 설정된 모델이 이미지 입력(Vision)을 지원하지 않습니다. "
    "텍스트만 전송하거나 Vision 지원 모델로 변경해주세요."
)


def _is_vision_unsupported_error(exc: BaseException) -> bool:
    is_bad_req = isinstance(exc, openai.BadRequestError)
    if not is_bad_req and "badrequest" not in type(exc).__name__.lower():
        return False
    low = str(exc).lower()
    return any(tok in low for tok in _VISION_ERROR_TOKENS)


def _trim_btw_transcript(transcript: Sequence[tuple[str, str]]) -> list[tuple[str, str]]:
    non_empty = [(role, text.strip()) for role, text in transcript if text and text.strip()]
    recent = non_empty[-_BTW_MAX_MESSAGES:]
    total = 0
    kept_reversed: list[tuple[str, str]] = []
    for role, text in reversed(recent):
        clipped = text[:4000] if len(text) > 4000 else text
        if total + len(clipped) > _BTW_MAX_CHARS and kept_reversed:
            break
        kept_reversed.append((role, clipped))
        total += len(clipped)
    return list(reversed(kept_reversed))


@dataclass(frozen=True)
class AgentRunRequest:
    """Immutable parameter object describing a new agent turn execution."""

    session_id: str
    workspace_path: Path
    mode: str
    user_message: str
    creds: LLMCredentials
    project_id: str | None = None
    pinned_skills: Sequence[str] = ()
    prior_messages: Sequence[tuple[str, str]] = ()
    image_data_urls: Sequence[str] = ()
    referenced_context: str = ""

    def build_graph_input(self, *, has_checkpoint: bool) -> dict[str, Any]:
        effective_text = (
            f"{self.referenced_context}\n\n{self.user_message}"
            if self.referenced_context.strip()
            else self.user_message
        )
        if self.image_data_urls:
            text_payload = (
                effective_text.strip()
                or "첨부된 이미지를 확인하고 요청에 맞게 도와주세요."
            )
            current_msg: tuple[str, str] | HumanMessage = HumanMessage(
                content=[
                    {"type": "text", "text": text_payload},
                    *(
                        {"type": "image_url", "image_url": {"url": url}}
                        for url in self.image_data_urls
                    ),
                ]
            )
        else:
            current_msg = ("user", effective_text)
        seed_messages: list[tuple[str, str] | HumanMessage] = [
            *(
                ("user" if role == "user" else "assistant", text)
                for role, text in self.prior_messages
                if not has_checkpoint and text.strip()
            ),
            current_msg,
        ]
        normalized_pins = [
            skill.strip()
            for skill in self.pinned_skills
            if isinstance(skill, str) and skill.strip()
        ]
        return {
            "messages": seed_messages,
            "skills_metadata": None,
            "plan_approved": False,
            **({"pinned_skills": normalized_pins} if normalized_pins else {}),
        }

    def cjk_source_texts(self) -> list[str]:
        return [
            *(text for role, text in self.prior_messages if role == "user"),
            self.user_message,
        ]


@dataclass(frozen=True)
class SideQuestionRequest:
    """Immutable parameter object describing a zero-persistence /btw side question."""

    question: str
    creds: LLMCredentials
    transcript: Sequence[tuple[str, str]] = ()
    workspace_name: str = ""
    referenced_context: str = ""


@dataclass(frozen=True)
class AgentResumeRequest:
    """Immutable parameter object describing a HITL interrupt resume execution."""

    session_id: str
    workspace_path: Path
    mode: str
    decision: str
    creds: LLMCredentials
    feedback: str | None = None
    project_id: str | None = None
    answers: Sequence[dict[str, object]] = ()

    def build_resume_command(self) -> Command[Any]:
        payload: dict[str, Any] = {
            "decision": self.decision,
            **({"feedback": self.feedback} if self.feedback else {}),
            **({"answers": list(self.answers)} if self.answers else {}),
        }
        return Command(resume=payload)

    def cjk_source_texts(self) -> list[str]:
        return [
            *([self.feedback] if self.feedback else []),
            *(
                value
                for answer in self.answers
                for value in answer.values()
                if isinstance(value, str)
            ),
        ]


class DeepAgentHarness:
    """Coordinate cached DeepAgents graphs and stream normalized HarnessEvents per run."""

    def __init__(
        self, *, config: AppConfig, artifact_store: ArtifactStore,
        model_factory: ModelFactory | None = None,
        checkpointer: BaseCheckpointSaver[Any] | None = None,
        global_skills_dir: Path | None = None, memories_root: Path | None = None,
        get_disabled_skills: Callable[[str | None], frozenset[str]] | None = None,
        is_guard_enabled: Callable[[str | None, str, str | None], bool] | None = None,
        mcp_store: McpConfigStore | None = None,
        mcp_runtime: McpToolRuntime | None = None,
        ui_quality_runner: SystomicRunner | None = None,
        max_cached_graphs: int = 8,
    ) -> None:
        self._config, self._artifact_store = config, artifact_store
        self._model_factory = model_factory or ModelFactory()
        self._checkpointer = checkpointer
        self._global_skills_dir = (global_skills_dir or config.skills_root).resolve()
        self._memories_root = (memories_root or config.memories_root).resolve()
        self._get_disabled_skills = get_disabled_skills
        self._is_guard_enabled = is_guard_enabled
        self._mcp_store = mcp_store
        self._mcp_runtime = mcp_runtime or McpToolRuntime()
        self._ui_quality_runner = ui_quality_runner or SystomicRunner(
            ui_lint_dir=config.ui_lint_dir
        )
        self._subdir_mw = subdir_agents.SubdirAgentsReadMiddleware(
            skip_root=True, max_sessions=config.max_cached_sessions
        )
        self._graph_cache = AgentGraphCache(
            config=config,
            artifact_store=artifact_store,
            model_factory=self._model_factory,
            checkpointer=checkpointer,
            global_skills_dir=self._global_skills_dir,
            subdir_middleware=self._subdir_mw,
            max_cached_graphs=max_cached_graphs,
        )
        self._shell_guard = ShellGuard()
        self._checkpoint_store = TurnCheckpointStore(
            config.checkpoints_root,
            max_checkpoints_per_session=config.max_session_checkpoints,
        )
        self._active_captures: dict[str, CheckpointCapture] = {}
        self._active_runs: dict[str, rc.RunCatalog] = {}
        self._unconsumed_steers: dict[str, list[steering_queue.SteerItem]] = {}
        self._leases = WorkspaceLeaseRegistry()
        self._read_trackers: OrderedDict[str, FileReadTracker] = OrderedDict()

    def _get_read_tracker(self, session_id: str) -> FileReadTracker:
        if session_id in self._read_trackers:
            self._read_trackers.move_to_end(session_id)
            return self._read_trackers[session_id]
        tracker = FileReadTracker()
        self._read_trackers[session_id] = tracker
        max_cached = self._config.max_cached_sessions
        if len(self._read_trackers) > max_cached:
            for oldest_id in list(self._read_trackers):
                if len(self._read_trackers) <= max_cached:
                    break
                if oldest_id != session_id and oldest_id not in self._active_runs:
                    self._read_trackers.pop(oldest_id, None)
        return tracker

    async def aclose(self) -> None:
        """Close underlying model HTTP clients cleanly."""
        await self._model_factory.aclose()

    def prune_orphaned_checkpoints(self, valid_session_ids: set[str]) -> int:
        active_ids = set(self._active_runs) | set(self._active_captures)
        return self._checkpoint_store.prune_orphaned_sessions(
            valid_session_ids, active_session_ids=active_ids
        )

    async def prune_orphaned_sqlite_checkpoints(self, valid_session_ids: set[str]) -> int:
        """Remove LangGraph SQLite checkpoints/writes whose thread_id no longer exists."""
        cp = await self._ready_checkpointer("adelete_thread")
        conn = getattr(cp, "conn", None)
        lock = getattr(cp, "lock", None)
        if conn is None or lock is None:
            return 0
        protected = valid_session_ids | set(self._active_runs) | set(self._active_captures)
        removed = 0
        async with lock:
            async with conn.execute("SELECT DISTINCT thread_id FROM checkpoints") as cur:
                rows = await cur.fetchall()
            orphan_ids = [
                str(r[0]) for r in rows if r and r[0] and str(r[0]) not in protected
            ]
            async with conn.execute("SELECT DISTINCT thread_id FROM writes") as cur:
                wrows = await cur.fetchall()
            for r in wrows:
                if r and r[0] and (tid := str(r[0])) not in protected and tid not in orphan_ids:
                    orphan_ids.append(tid)
            for tid in orphan_ids:
                await conn.execute("DELETE FROM checkpoints WHERE thread_id = ?", (tid,))
                await conn.execute("DELETE FROM writes WHERE thread_id = ?", (tid,))
                removed += 1
            if removed:
                await conn.commit()
                await conn.execute("PRAGMA incremental_vacuum(200);")
                await conn.commit()
        return removed

    async def _strip_persisted_images(self, graph: Any, run_cfg: Mapping[str, Any]) -> None:
        """Replace base64 image_url payloads in persisted checkpoint state after turn settles."""
        if not hasattr(graph, "aget_state") or not hasattr(graph, "aupdate_state"):
            return
        try:
            state = await graph.aget_state(run_cfg)
            values = getattr(state, "values", None)
            messages = values.get("messages") if isinstance(values, Mapping) else None
            if not isinstance(messages, Sequence):
                return
            patched: list[Any] = []
            for msg in messages:
                content = getattr(msg, "content", None)
                if not isinstance(content, list):
                    continue
                changed = False
                new_blocks: list[Any] = []
                for block in content:
                    if (
                        isinstance(block, Mapping)
                        and block.get("type") == "image_url"
                        and isinstance(img := block.get("image_url"), Mapping)
                        and isinstance(url := img.get("url"), str)
                        and url.startswith("data:image/")
                    ):
                        new_blocks.append(
                            {
                                "type": "text",
                                "text": "[Attached image omitted from persisted history]",
                            }
                        )
                        changed = True
                    else:
                        new_blocks.append(block)
                if changed and hasattr(msg, "model_copy"):
                    patched.append(msg.model_copy(update={"content": new_blocks}))
            if patched:
                await graph.aupdate_state(run_cfg, {"messages": patched})
        except Exception:
            logger.debug("agent.checkpoint_image_strip_skipped", exc_info=True)

    async def _prune_thread_checkpoints(self, session_id: str) -> None:
        """Keep only the latest root superstep checkpoint for *session_id* after turn completion."""
        cp = await self._ready_checkpointer("adelete_thread")
        conn = getattr(cp, "conn", None)
        lock = getattr(cp, "lock", None)
        if conn is None or lock is None:
            return
        try:
            async with lock:
                async with conn.execute(
                    "SELECT checkpoint_id FROM checkpoints "
                    "WHERE thread_id = ? AND checkpoint_ns = '' "
                    "ORDER BY checkpoint_id DESC LIMIT 1",
                    (session_id,),
                ) as cur:
                    row = await cur.fetchone()
                if row is None or not row[0]:
                    return
                latest_id = str(row[0])
                await conn.execute(
                    "DELETE FROM checkpoints WHERE thread_id = ? "
                    "AND NOT (checkpoint_ns = '' AND checkpoint_id = ?)",
                    (session_id, latest_id),
                )
                await conn.execute(
                    "DELETE FROM writes WHERE thread_id = ? "
                    "AND NOT (checkpoint_ns = '' AND checkpoint_id = ?)",
                    (session_id, latest_id),
                )
                await conn.commit()
                await conn.execute("PRAGMA incremental_vacuum(200);")
                await conn.commit()
        except Exception:
            logger.debug("agent.checkpoint_prune_skipped", exc_info=True)

    def workspace_owner(self, workspace_path: Path | str) -> str | None:
        return self._leases.owner(workspace_path)

    def try_acquire_workspace(self, workspace_path: Path | str, session_id: str) -> str | None:
        return self._leases.try_acquire(workspace_path, session_id)

    async def release_workspace(self, session_id: str) -> None:
        await self._leases.release_session(session_id)

    def pop_unconsumed_steers(self, session_id: str) -> list[steering_queue.SteerItem]:
        return self._unconsumed_steers.pop(session_id, [])

    def enqueue_steer(
        self, session_id: str, content: str, *, pinned_skills: list[str] | None = None
    ) -> steering_queue.SteerItem | None:
        if (catalog := self._active_runs.get(session_id)) is None or catalog.steering_inbox is None:
            return None
        if catalog.cjk_allowance is not None:
            catalog.cjk_allowance.absorb_user_text(content)
        pins = tuple(s.strip() for s in (pinned_skills or ()) if isinstance(s, str) and s.strip())
        steer_item = steering_queue.SteerItem(
            id=uuid.uuid4().hex[:12], raw_content=content, pinned_skills=pins
        )
        catalog.steering_inbox.append(steer_item)
        return steer_item

    async def _ready_checkpointer(self, attr: str) -> BaseCheckpointSaver[Any] | None:
        if self._checkpointer is None or not hasattr(self._checkpointer, attr):
            return None
        if callable(setup_fn := getattr(self._checkpointer, "setup", None)) and inspect.isawaitable(
            coro := setup_fn()
        ):
            await coro
        return self._checkpointer

    async def reset_thread(self, session_id: str) -> None:
        self._active_captures.pop(session_id, None)
        self._read_trackers.pop(session_id, None)
        self._unconsumed_steers.pop(session_id, None)
        self._subdir_mw.clear_session(session_id)
        if (checkpointer := await self._ready_checkpointer("adelete_thread")) is not None:
            await checkpointer.adelete_thread(session_id)

    async def finalize_pending_capture(self, session_id: str) -> tuple[str | None, list[str]]:
        capture = self._active_captures.pop(session_id, None)
        return await capture.finalize() if capture is not None else (None, [])

    async def delete_thread(self, session_id: str) -> None:
        await self.reset_thread(session_id)
        self._checkpoint_store.delete_session_checkpoints(session_id)

    async def revert_checkpoints(
        self, session_id: str, workspace_path: Path, checkpoint_ids_newest_first: list[str]
    ) -> list[str]:
        reverted = await self._checkpoint_store.revert_checkpoints(
            session_id, workspace_path, checkpoint_ids_newest_first
        )
        await self.reset_thread(session_id)
        return reverted

    async def has_thread_checkpoint(self, session_id: str) -> bool:
        checkpointer = await self._ready_checkpointer("aget_tuple")
        thread_cfg = {"configurable": {"thread_id": session_id}}
        return checkpointer is not None and await checkpointer.aget_tuple(thread_cfg) is not None

    async def compact_session(
        self, *, session_id: str, creds: LLMCredentials,
        transcript: Sequence[tuple[str, str]],
        focus: str | None = None, before_tokens_hint: int | None = None,
    ) -> CompactionOutcome:
        checkpoint_hint = before_tokens_hint or 0
        if (checkpointer := await self._ready_checkpointer("aget_tuple")) is not None:
            tup = await checkpointer.aget_tuple({"configurable": {"thread_id": session_id}})
            ckpt = getattr(tup, "checkpoint", None) if tup is not None else None
            channel_values = ckpt.get("channel_values") if isinstance(ckpt, Mapping) else None
            messages = (
                channel_values.get("messages") if isinstance(channel_values, Mapping) else None
            )
            if isinstance(messages, Sequence):
                estimated = sum(
                    estimate_message_content_tokens(getattr(msg, "content", "")) + 12
                    for msg in messages
                )
                checkpoint_hint = max(checkpoint_hint, estimated + 1_200)
        model = self._model_factory.build(creds)
        outcome = await compact_conversation_history(
            model, transcript, focus=focus, before_tokens_hint=checkpoint_hint or None,
        )
        await self.reset_thread(session_id)
        return outcome

    async def stream_run(self, request: AgentRunRequest) -> AsyncIterator[HarnessEvent]:
        has_checkpoint = (
            await self.has_thread_checkpoint(request.session_id)
            if request.prior_messages
            else True
        )
        graph_input = request.build_graph_input(has_checkpoint=has_checkpoint)
        async for event in self._execute_stream(
            request, graph_input, request.cjk_source_texts()
        ):
            yield event

    async def stream_resume(self, request: AgentResumeRequest) -> AsyncIterator[HarnessEvent]:
        async for event in self._execute_stream(
            request, request.build_resume_command(), request.cjk_source_texts()
        ):
            yield event

    async def stream_side_question(
        self, request: SideQuestionRequest
    ) -> AsyncIterator[HarnessEvent]:
        """Stream an isolated read-only /btw answer without checkpointer or DB mutation."""
        allowance = CjkAllowance()
        for role, text in request.transcript:
            if role == "user":
                allowance.absorb_user_text(text)
        allowance.absorb_user_text(request.question)
        think_s, tok_s = CjkStreamSanitizer(allowance), CjkStreamSanitizer(allowance)

        ws_note = f" (Workspace: `{request.workspace_name}`)" if request.workspace_name else ""
        sys_prompt = (
            f"You are answering a quick `/btw` side question{ws_note}.\n"
            "Rules:\n"
            "- Read-only side thread: you have NO tools and cannot edit files or run commands.\n"
            "- Answer concisely using only the provided conversation and referenced files.\n"
            "- If the provided context lacks details, state what is missing without guessing.\n"
            "- Respond in the user's language (Korean if the user asks in Korean)."
        )
        lc_messages: list[SystemMessage | HumanMessage | AIMessage] = [
            SystemMessage(content=sys_prompt),
            *(
                HumanMessage(content=text) if role == "user" else AIMessage(content=text)
                for role, text in _trim_btw_transcript(request.transcript)
            ),
        ]
        question_text = (
            f"{request.referenced_context}\n\n{request.question}"
            if request.referenced_context.strip()
            else request.question
        )
        lc_messages.append(HumanMessage(content=question_text))

        try:
            model = self._model_factory.build(request.creds)
            async for chunk in model.astream(lc_messages):
                for ev in extract_chunk_events(chunk, None, think_s, tok_s):
                    yield ev
            yield HarnessEvent("done", {})
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning(
                "agent.btw_failed",
                extra={
                    "event": "agent.btw_failed",
                    "error_type": type(exc).__name__,
                    "model": request.creds.model,
                },
            )
            redacted = request.creds.redact_secrets(str(exc))
            yield HarnessEvent("error", {"code": "BTW_EXECUTION_ERROR", "message": redacted})

    async def _emit_artifacts(
        self, session_id: str, previous_mtimes: dict[ArtifactKind, float]
    ) -> list[HarnessEvent]:
        def _collect() -> tuple[dict[ArtifactKind, float], list[HarnessEvent]]:
            current = self._artifact_store.snapshot_mtimes(session_id)
            get_doc = self._artifact_store.get_artifact
            events = [
                HarnessEvent("artifact_updated", get_doc(session_id, kind).model_dump(mode="json"))
                for kind, mtime in current.items()
                if previous_mtimes.get(kind) != mtime
            ]
            return current, events

        current, events = await asyncio.to_thread(_collect)
        previous_mtimes.clear()
        previous_mtimes.update(current)
        return events

    def _build_run_catalog(
        self,
        request: AgentRunRequest | AgentResumeRequest,
        cjk_texts: Iterable[str],
        *,
        mcp_read_only_tools: frozenset[str] = frozenset(),
        mcp_tools: Sequence[Any] = (),
        extra_secrets: Sequence[str] = (),
        systomic_enabled: bool = False,
    ) -> rc.RunCatalog:
        resolved_workspace = request.workspace_path.resolve()
        memory_dir: Path | None = None
        if request.project_id and request.project_id.strip():
            safe_id = Path(request.project_id).name
            if not safe_id or safe_id in {".", ".."}:
                raise PathEscapeError(request.project_id)
            projects_root = (self._memories_root / "projects").resolve()
            memory_dir = fs.resolve_confined(projects_root, safe_id, reject_root=True)
        allowance = CjkAllowance()
        for text in cjk_texts:
            if text and text.strip():
                allowance.absorb_user_text(text)
        is_coding_mode = request.mode in {"approve", "plan", "auto"}
        read_tracker = self._get_read_tracker(request.session_id)
        return rc.RunCatalog(
            session_id=request.session_id,
            project_id=request.project_id or "",
            workspace_path=resolved_workspace,
            mode=request.mode,
            artifacts_dir=self._artifact_store.session_dir(request.session_id),
            project_memory_dir=memory_dir,
            shell_guard=self._shell_guard,
            secret_values=(request.creds.api_key, *extra_secrets),
            disabled_skills=(
                self._get_disabled_skills(request.project_id)
                if self._get_disabled_skills is not None
                else frozenset()
            ),
            mcp_read_only_tools=mcp_read_only_tools,
            git_tracker=(
                git_evidence.GitEvidenceTracker(workspace_path=resolved_workspace)
                if is_coding_mode
                else None
            ),
            checkpoint_capture=(
                self._checkpoint_store.new_capture(request.session_id, resolved_workspace)
                if is_coding_mode
                else None
            ),
            verification_tracker=verification.VerificationTracker() if is_coding_mode else None,
            ui_quality_tracker=(
                ui_quality_mw.UiQualityTracker()
                if is_coding_mode and systomic_enabled
                else None
            ),
            ui_quality_runner=(
                self._ui_quality_runner if is_coding_mode and systomic_enabled else None
            ),
            steering_inbox=[],
            cjk_allowance=allowance,
            loop_tracker=loop_guard.LoopTracker(),
            read_tracker=read_tracker,
            lease_registry=self._leases if is_coding_mode else None,
            lease_wait_s=self._config.workspace_lease_wait_s,
            soft_step_limit=self._config.soft_step_limit,
            mcp_tool_map={t.name: t for t in mcp_tools if getattr(t, "name", None)},
        )

    async def _build_turn_meta(
        self, catalog: rc.RunCatalog, tracker: RunStreamTracker, *, include_stamp: bool
    ) -> tuple[list[str], HarnessEvent | None]:
        capture = catalog.checkpoint_capture
        if capture is not None:
            self._active_captures.pop(catalog.session_id, None)
        checkpoint_id, changed_files = await capture.finalize() if capture is not None else (
            None, []
        )
        stamp = catalog.verification_tracker.stamp if catalog.verification_tracker else None
        trace = tracker.build_trace()
        should_emit_stamp = bool(include_stamp and stamp and stamp != "not_needed")
        if checkpoint_id is None and trace is None and not should_emit_stamp:
            return changed_files, None
        return changed_files, HarnessEvent("turn_meta", {
            "checkpoint_id": checkpoint_id,
            "changed_files": changed_files,
            "verification_stamp": stamp,
            "trace": trace,
        })

    async def _build_steer_event(
        self, catalog: rc.RunCatalog, tracker: RunStreamTracker, entries: list[dict[str, Any]]
    ) -> HarnessEvent:
        stamp = catalog.verification_tracker.stamp if catalog.verification_tracker else None
        trace = tracker.rotate_segment()
        capture = catalog.checkpoint_capture
        checkpoint_id, changed_files = await capture.rotate_segment() if capture else (None, [])
        return HarnessEvent("steer_applied", {
            "messages": entries,
            "segment_checkpoint_id": checkpoint_id,
            "segment_changed_files": changed_files,
            "segment_verification_stamp": stamp,
            "segment_trace": trace,
        })

    async def _execute_stream(
        self,
        request: AgentRunRequest | AgentResumeRequest,
        graph_input: dict[str, Any] | Command[Any],
        cjk_texts: Iterable[str],
    ) -> AsyncIterator[HarnessEvent]:
        creds, mode = request.creds, request.mode
        active_mcp = (
            await asyncio.to_thread(
                self._mcp_store.resolve_active_servers,
                workspace_path=str(request.workspace_path),
                project_id=request.project_id,
            )
            if self._mcp_store is not None
            else []
        )
        mcp_secrets = tuple(
            v
            for srv in active_mcp
            for v in (*srv.env.values(), *srv.headers.values())
            if isinstance(v, str) and len(v) >= 4
        )
        systomic_enabled = (
            await asyncio.to_thread(
                self._is_guard_enabled,
                request.project_id,
                "systomic",
                str(request.workspace_path),
            )
            if request.mode in {"approve", "plan", "auto"} and self._is_guard_enabled is not None
            else (request.mode in {"approve", "plan", "auto"})
        )
        async with self._mcp_runtime.open_session_tools(
            active_mcp, mode=mode
        ) as (mcp_tools, mcp_ro_names):
            graph = self._graph_cache.get_or_build(creds, mode, extra_tools=mcp_tools)
            catalog = self._build_run_catalog(
                request,
                cjk_texts,
                mcp_read_only_tools=mcp_ro_names,
                mcp_tools=mcp_tools,
                extra_secrets=mcp_secrets,
                systomic_enabled=systomic_enabled,
            )
            async for event in self._run_graph_stream(
                request, graph, catalog, graph_input
            ):
                yield event

    async def _run_graph_stream(
        self,
        request: AgentRunRequest | AgentResumeRequest,
        graph: Any,
        catalog: rc.RunCatalog,
        graph_input: dict[str, Any] | Command[Any],
    ) -> AsyncIterator[HarnessEvent]:
        session_id, creds, mode = request.session_id, request.creds, request.mode
        tracker = RunStreamTracker(catalog.cjk_allowance or CjkAllowance())
        run_cfg = {
            "configurable": {"thread_id": session_id},
            "recursion_limit": self._config.max_recursion_limit,
        }
        prev_mtimes = await asyncio.to_thread(self._artifact_store.snapshot_mtimes, session_id)
        init_wt_mtime = prev_mtimes.get(ArtifactKind.WALKTHROUGH)
        self._unconsumed_steers.pop(session_id, None)
        self._active_runs[session_id] = catalog
        if catalog.checkpoint_capture is not None:
            self._active_captures[session_id] = catalog.checkpoint_capture
        current_input: dict[str, Any] | Command[Any] = graph_input

        try:
            async with rc.RunContext.activate(catalog):
                try:
                    if isinstance(graph_input, dict) and catalog.git_tracker is not None:
                        await catalog.git_tracker.capture_baseline()
                    tracker.reset_clock()
                    while True:
                        async for item in graph.astream(
                            current_input, config=run_cfg,  # type: ignore[arg-type]
                            stream_mode=["messages", "updates"], subgraphs=True,
                        ):
                            if not isinstance(item, tuple) or len(item) != 3:
                                continue
                            namespace, mode_name, payload = item
                            if mode_name == "messages" and isinstance(payload, tuple):
                                meta = payload[1] if len(payload) > 1 else None
                                for ev in tracker.extract_message_events(
                                    namespace, payload[0], meta
                                ):
                                    yield ev
                            elif mode_name == "updates" and isinstance(payload, Mapping):
                                steers = (
                                    []
                                    if namespace
                                    else extract_steered_entries(payload, tracker.emitted_steers)
                                )
                                if steers:
                                    yield await self._build_steer_event(catalog, tracker, steers)
                                for ev in tracker.extract_update_events(namespace, payload):
                                    yield ev
                                for art_ev in await self._emit_artifacts(session_id, prev_mtimes):
                                    yield art_ev
                                while catalog.notices:
                                    yield HarnessEvent("workspace_busy", catalog.notices.pop(0))
                        while catalog.notices:
                            yield HarnessEvent("workspace_busy", catalog.notices.pop(0))
                        remaining_steers = steering_queue.drain_steers(catalog.steering_inbox)
                        if not tracker.interrupted and remaining_steers:
                            tracker.emitted_steers.update(item.id for item in remaining_steers)
                            pins = list(dict.fromkeys(
                                pin for item in remaining_steers for pin in item.pinned_skills
                            ))
                            yield await self._build_steer_event(
                                catalog, tracker, [item.to_entry() for item in remaining_steers]
                            )
                            current_input = {
                                "messages": [
                                    ("user", item.formatted_content) for item in remaining_steers
                                ],
                                **({"pinned_skills": pins} if pins else {}),
                            }
                            continue
                        break
                except Exception as exc:
                    logger.exception("agent.stream_failed", extra={
                        "event": "agent.stream_failed", "error_type": type(exc).__name__,
                        "model": creds.model, "base_url": creds.base_url, "mode": catalog.mode,
                    })
                    err_meta = (
                        await self._build_turn_meta(catalog, tracker, include_stamp=False)
                    )[1]
                    if err_meta is not None:
                        yield err_meta
                    redacted = creds.redact_secrets(str(exc))
                    has_images = isinstance(request, AgentRunRequest) and bool(
                        request.image_data_urls
                    )
                    if has_images and _is_vision_unsupported_error(exc):
                        yield HarnessEvent(
                            "error",
                            {"code": "VISION_NOT_SUPPORTED", "message": _VISION_UNSUPPORTED_MSG},
                        )
                    else:
                        yield HarnessEvent(
                            "error", {"code": "AGENT_EXECUTION_ERROR", "message": redacted}
                        )
                    return
        finally:
            if (prev_cat := self._active_runs.pop(session_id, None)) and (
                unconsumed := steering_queue.drain_steers(prev_cat.steering_inbox)
            ):
                self._unconsumed_steers[session_id] = unconsumed
            await asyncio.shield(self._leases.release_session(session_id))

        if catalog.git_tracker is not None:
            if catalog.git_tracker.latest is None:
                await catalog.git_tracker.refresh()
            else:
                await catalog.git_tracker.refresh_if_dirty()
        changed, meta_ev = await self._build_turn_meta(catalog, tracker, include_stamp=True)
        has_git = catalog.git_tracker is not None and catalog.git_tracker.has_changes
        git_changed = catalog.git_tracker.changed_files if has_git and catalog.git_tracker else []
        combined = sorted(set(git_changed) | set(changed))
        wt_mtime = (await asyncio.to_thread(self._artifact_store.snapshot_mtimes, session_id)).get(
            ArtifactKind.WALKTHROUGH
        )
        if (
            not tracker.interrupted and mode in {"approve", "auto", "plan"}
            and combined and wt_mtime == init_wt_mtime
        ):
            stamp = catalog.verification_tracker.stamp if catalog.verification_tracker else None
            wt_md = artifact_workflow.render_fallback_walkthrough(
                tracker.last_assistant_text, combined, stamp
            )
            await asyncio.to_thread(
                self._artifact_store.append_walkthrough_section, session_id, wt_md
            )
        for art_ev in await self._emit_artifacts(session_id, prev_mtimes):
            yield art_ev
        if meta_ev is not None:
            yield meta_ev
        if combined or has_git:
            yield HarnessEvent("diff_changed", {"changed_files": combined})
        if not tracker.interrupted:
            if isinstance(request, AgentRunRequest) and request.image_data_urls:
                await self._strip_persisted_images(graph, run_cfg)
            await self._prune_thread_checkpoints(session_id)
            yield HarnessEvent("done", {"session_id": session_id})
