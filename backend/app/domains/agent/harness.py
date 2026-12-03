"""DeepAgents execution harness coordinating graph lifecycle, checkpoints, and HITL."""

from __future__ import annotations

import inspect
import logging
import uuid
from collections import OrderedDict
from collections.abc import AsyncIterator, Iterable, Mapping, Sequence
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import aiosqlite
from deepagents import create_deep_agent
from deepagents.middleware.filesystem import FilesystemPermission
from langchain.agents.middleware import TodoListMiddleware
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from langgraph.types import Command

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.checkpoints import CheckpointCapture, TurnCheckpointStore
from backend.app.domains.agent.cjk_guard import CjkAllowance
from backend.app.domains.agent.compaction import (
    CompactionOutcome,
    compact_conversation_history,
    estimate_text_tokens,
)
from backend.app.domains.agent.middleware import (
    artifact_workflow,
    git_evidence,
    language_guard,
    model_retries,
    run_prompt,
    steering_queue,
    subdir_agents,
    tool_errors,
    verification,
)
from backend.app.domains.agent.model_adapter import ModelFactory
from backend.app.domains.agent.sandbox_mounts import (
    GuardedLocalShellSandbox,
    VirtualWorkspaceRouter,
)
from backend.app.domains.agent.shell_guard import ShellGuard
from backend.app.domains.agent.stream_events import (
    HarnessEvent,
    RunStreamTracker,
    extract_steered_entries,
)
from backend.app.domains.agent.subagents import build_subagents
from backend.app.domains.agent.tools.ask_user import build_ask_user_tool
from backend.app.domains.artifacts.entities import ArtifactKind
from backend.app.domains.artifacts.store import ArtifactStore
from backend.app.shared import fs
from backend.app.shared.config import AppConfig, normalize_sqlite_journal_mode
from backend.app.shared.errors import PathEscapeError
from backend.app.shared.llm_credentials import LLMCredentials

logger = logging.getLogger(__name__)
_ASK_PERMS = [FilesystemPermission(operations=["write"], paths=["/**"], mode="deny")]


@asynccontextmanager
async def open_checkpointer(
    sqlite_path: Path, *, journal_mode: str = "WAL", busy_timeout_ms: int = 15_000
) -> AsyncIterator[AsyncSqliteSaver]:
    mode = normalize_sqlite_journal_mode(journal_mode)
    async with aiosqlite.connect(sqlite_path, timeout=max(5.0, busy_timeout_ms / 1000.0)) as conn:
        await conn.execute(f"PRAGMA busy_timeout={busy_timeout_ms};")
        saver = AsyncSqliteSaver(conn)
        await saver.setup()
        await conn.execute(f"PRAGMA busy_timeout={busy_timeout_ms};")
        async with conn.execute(f"PRAGMA journal_mode={mode};") as cur:
            row = await cur.fetchone()
            actual = str(row[0]).upper() if row and row[0] else ""
        if actual != mode:
            raise RuntimeError(
                f"Failed to set LangGraph checkpointer journal_mode='{mode}' "
                f"(effective='{actual}') at '{sqlite_path}'."
            )
        await conn.execute(f"PRAGMA synchronous={'FULL' if mode == 'DELETE' else 'NORMAL'};")
        await conn.commit()
        yield saver


class DeepAgentHarness:
    """Build cached DeepAgents graphs and stream normalized HarnessEvents per run."""

    def __init__(
        self, *, config: AppConfig, artifact_store: ArtifactStore,
        model_factory: ModelFactory | None = None,
        checkpointer: BaseCheckpointSaver[Any] | None = None,
        global_skills_dir: Path | None = None, memories_root: Path | None = None,
        max_cached_graphs: int = 8,
    ) -> None:
        self._config, self._artifact_store = config, artifact_store
        self._model_factory = model_factory or ModelFactory()
        self._checkpointer, self._max_cached_graphs = checkpointer, max_cached_graphs
        self._global_skills_dir = (global_skills_dir or config.skills_root).resolve()
        self._memories_root = (memories_root or config.memories_root).resolve()
        self._graphs: OrderedDict[tuple[str, str], Any] = OrderedDict()
        self._subdir_mw = subdir_agents.SubdirAgentsReadMiddleware(skip_root=True)
        self._shell_guard = ShellGuard()
        self._checkpoint_store = TurnCheckpointStore(config.checkpoints_root)
        self._active_captures: dict[str, CheckpointCapture] = {}
        self._active_runs: dict[str, rc.RunCatalog] = {}
        self._unconsumed_steers: dict[str, list[steering_queue.SteerItem]] = {}

    def pop_unconsumed_steers(self, session_id: str) -> list[steering_queue.SteerItem]:
        return self._unconsumed_steers.pop(session_id, [])

    def enqueue_steer(
        self, session_id: str, content: str, *, pinned_skills: list[str] | None = None
    ) -> steering_queue.SteerItem | None:
        if (cat := self._active_runs.get(session_id)) is None or cat.steering_inbox is None:
            return None
        if cat.cjk_allowance is not None:
            cat.cjk_allowance.absorb_user_text(content)
        pins = tuple(s.strip() for s in (pinned_skills or ()) if isinstance(s, str) and s.strip())
        item = steering_queue.SteerItem(
            id=uuid.uuid4().hex[:12], raw_content=content, pinned_skills=pins
        )
        cat.steering_inbox.append(item)
        return item

    async def _ready_cp(self, attr: str) -> BaseCheckpointSaver[Any] | None:
        if self._checkpointer is None or not hasattr(self._checkpointer, attr):
            return None
        if callable(s := getattr(self._checkpointer, "setup", None)) and inspect.isawaitable(
            coro := s()
        ):
            await coro
        return self._checkpointer

    async def reset_thread(self, session_id: str) -> None:
        self._active_captures.pop(session_id, None)
        self._subdir_mw.clear_session(session_id)
        if (cp := await self._ready_cp("adelete_thread")) is not None:
            await cp.adelete_thread(session_id)

    async def finalize_pending_capture(self, session_id: str) -> tuple[str | None, list[str]]:
        cap = self._active_captures.pop(session_id, None)
        return await cap.finalize() if cap is not None else (None, [])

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
        cp, cfg = await self._ready_cp("aget_tuple"), {"configurable": {"thread_id": session_id}}
        return cp is not None and await cp.aget_tuple(cfg) is not None

    async def compact_session(
        self, *, session_id: str, creds: LLMCredentials,
        transcript: Sequence[tuple[str, str]],
        focus: str | None = None, before_tokens_hint: int | None = None,
    ) -> CompactionOutcome:
        cp_hint = before_tokens_hint or 0
        if (cp := await self._ready_cp("aget_tuple")) is not None:
            tup = await cp.aget_tuple({"configurable": {"thread_id": session_id}})
            ckpt = getattr(tup, "checkpoint", None) if tup is not None else None
            cv = ckpt.get("channel_values") if isinstance(ckpt, Mapping) else None
            msgs = cv.get("messages") if isinstance(cv, Mapping) else None
            if isinstance(msgs, Sequence):
                est = sum(
                    estimate_text_tokens(str(getattr(m, "content", "") or "")) + 12
                    for m in msgs
                )
                cp_hint = max(cp_hint, est + 1_200)
        model = self._model_factory.build(creds)
        outcome = await compact_conversation_history(
            model, transcript, focus=focus, before_tokens_hint=cp_hint or None,
        )
        await self.reset_thread(session_id)
        return outcome

    async def stream_run(
        self, *, session_id: str, workspace_path: Path, mode: str, user_message: str,
        creds: LLMCredentials, project_id: str | None = None,
        pinned_skills: list[str] | None = None,
        prior_messages: list[tuple[str, str]] | None = None,
    ) -> AsyncIterator[HarnessEvent]:
        pm = prior_messages or ()
        has_cp = await self.has_thread_checkpoint(session_id) if pm else True
        seed = [
            *(
                ("user" if r == "user" else "assistant", t)
                for r, t in pm
                if not has_cp and t.strip()
            ),
            ("user", user_message),
        ]
        pins = [s.strip() for s in (pinned_skills or ()) if isinstance(s, str) and s.strip()]
        inp: dict[str, Any] = {
            "messages": seed, "skills_metadata": None, "plan_approved": False,
            **({"pinned_skills": pins} if pins else {}),
        }
        texts = [*(t for r, t in pm if r == "user"), user_message]
        async for ev in self._execute_stream(
            session_id, workspace_path, mode, creds, project_id, texts, inp
        ):
            yield ev

    async def stream_resume(
        self, *, session_id: str, workspace_path: Path, mode: str, decision: str,
        feedback: str | None, creds: LLMCredentials, project_id: str | None = None,
        answers: list[dict[str, object]] | None = None,
    ) -> AsyncIterator[HarnessEvent]:
        texts = [
            *([feedback] if feedback else []),
            *(v for ans in (answers or ()) for v in ans.values() if isinstance(v, str)),
        ]
        payload: dict[str, Any] = {
            "decision": decision,
            **({"feedback": feedback} if feedback else {}),
            **({"answers": answers} if answers else {}),
        }
        async for ev in self._execute_stream(
            session_id, workspace_path, mode, creds, project_id, texts, Command(resume=payload)
        ):
            yield ev

    def _emit_artifacts(self, sid: str, prev: dict[ArtifactKind, float]) -> list[HarnessEvent]:
        cur, get = self._artifact_store.snapshot_mtimes(sid), self._artifact_store.get_artifact
        evs = [
            HarnessEvent("artifact_updated", get(sid, k).model_dump(mode="json"))
            for k, m in cur.items() if prev.get(k) != m
        ]
        prev.clear()
        prev.update(cur)
        return evs

    def _get_or_build_graph(self, creds: LLMCredentials, mode: str) -> Any:
        cache_key = (creds.cache_fingerprint(), mode)
        if (graph := self._graphs.get(cache_key)) is not None:
            self._graphs.move_to_end(cache_key)
            return graph
        model, is_ask = self._model_factory.build(creds), mode == "ask"
        b_dir, g_dir = self._config.bundled_skills_dir, self._global_skills_dir
        backend = (
            VirtualWorkspaceRouter(b_dir, global_skills_dir=g_dir, read_only_workspace=True)
            if is_ask else GuardedLocalShellSandbox(b_dir, global_skills_dir=g_dir)
        )
        mem_mw = run_prompt.DynamicMemoryMiddleware(
            backend=backend, sources=list(run_prompt.PROJECT_MEMORY_SOURCES),
            add_cache_control=True, system_prompt=run_prompt.PROJECT_MEMORY_SYSTEM_PROMPT,
        )
        graph = create_deep_agent(
            model=model, tools=[build_ask_user_tool()], backend=backend,
            permissions=_ASK_PERMS if is_ask else None, skills=["/skills/"],
            subagents=build_subagents(mode=mode, model=model), checkpointer=self._checkpointer,
            middleware=[
                *(() if is_ask else (TodoListMiddleware(),)),
                steering_queue.SteeringQueueMiddleware(),
                run_prompt.RunPromptMiddleware(mode), mem_mw, self._subdir_mw,
                language_guard.LanguageGuardMiddleware(), tool_errors.ToolErrorMiddleware(),
                model_retries.ModelRetryMiddleware(),
                *(() if is_ask else (verification.VerificationLoopMiddleware(),)),
                artifact_workflow.ArtifactWorkflowMiddleware(artifact_store=self._artifact_store),
            ],
        )
        self._graphs[cache_key] = graph
        while len(self._graphs) > self._max_cached_graphs:
            self._graphs.popitem(last=False)
        info = {"event": "agent.graph_built", "model": creds.model, "base_url": creds.base_url}
        logger.info(
            "agent.graph_built", extra={**info, "mode": mode, "cache_fingerprint": cache_key[0]}
        )
        return graph

    def _new_catalog(
        self, sid: str, ws: Path, mode: str, creds: LLMCredentials,
        project_id: str | None, cjk_texts: Iterable[str],
    ) -> rc.RunCatalog:
        mem_dir: Path | None = None
        if project_id and project_id.strip():
            if not (safe_id := Path(project_id).name) or safe_id in {".", ".."}:
                raise PathEscapeError(project_id)
            projects_root = (self._memories_root / "projects").resolve()
            mem_dir = fs.resolve_confined(projects_root, safe_id, reject_root=True)
        alw = CjkAllowance()
        for txt in cjk_texts:
            if txt and txt.strip():
                alw.absorb_user_text(txt)
        is_coding = mode in {"plan", "auto"}
        return rc.RunCatalog(
            session_id=sid, project_id=project_id or "", workspace_path=ws, mode=mode,
            artifacts_dir=self._artifact_store.session_dir(sid), project_memory_dir=mem_dir,
            shell_guard=self._shell_guard, secret_values=(creds.api_key,),
            git_tracker=git_evidence.GitEvidenceTracker(workspace_path=ws) if is_coding else None,
            checkpoint_capture=self._checkpoint_store.new_capture(sid, ws) if is_coding else None,
            verification_tracker=verification.VerificationTracker() if is_coding else None,
            steering_inbox=[], cjk_allowance=alw, soft_step_limit=self._config.soft_step_limit,
        )

    async def _build_turn_meta(
        self, catalog: rc.RunCatalog, tracker: RunStreamTracker, *, with_stamp: bool
    ) -> tuple[list[str], HarnessEvent | None]:
        cap = catalog.checkpoint_capture
        if cap is not None:
            self._active_captures.pop(catalog.session_id, None)
        cid, changed = await cap.finalize() if cap is not None else (None, [])
        stamp = catalog.verification_tracker.stamp if catalog.verification_tracker else None
        tr = tracker.build_trace()
        if cid is None and tr is None and not (with_stamp and stamp and stamp != "not_needed"):
            return changed, None
        return changed, HarnessEvent("turn_meta", {
            "checkpoint_id": cid,
            "changed_files": changed,
            "verification_stamp": stamp,
            "trace": tr,
        })

    async def _build_steer_event(
        self, catalog: rc.RunCatalog, tracker: RunStreamTracker, entries: list[dict[str, Any]]
    ) -> HarnessEvent:
        stamp = catalog.verification_tracker.stamp if catalog.verification_tracker else None
        tr = tracker.rotate_segment()
        cap = catalog.checkpoint_capture
        cid, changed = await cap.rotate_segment() if cap else (None, [])
        return HarnessEvent("steer_applied", {
            "messages": entries, "segment_checkpoint_id": cid, "segment_changed_files": changed,
            "segment_verification_stamp": stamp, "segment_trace": tr,
        })

    async def _execute_stream(
        self, sid: str, workspace_path: Path, mode: str, creds: LLMCredentials,
        project_id: str | None, cjk_texts: Iterable[str], graph_input: dict[str, Any] | Command,
    ) -> AsyncIterator[HarnessEvent]:
        graph = self._get_or_build_graph(creds, mode)
        catalog = self._new_catalog(
            sid, workspace_path.resolve(), mode, creds, project_id, cjk_texts
        )
        tracker = RunStreamTracker(catalog.cjk_allowance or CjkAllowance())
        cfg = {
            "configurable": {"thread_id": sid}, "recursion_limit": self._config.max_recursion_limit
        }
        prev_mtimes = self._artifact_store.snapshot_mtimes(sid)
        init_wt_mtime = prev_mtimes.get(ArtifactKind.WALKTHROUGH)
        self._unconsumed_steers.pop(sid, None)
        self._active_runs[sid] = catalog
        if catalog.checkpoint_capture is not None:
            self._active_captures[sid] = catalog.checkpoint_capture
        current_input: dict[str, Any] | Command = graph_input

        try:
            async with rc.RunContext.activate(catalog):
                try:
                    if isinstance(graph_input, dict) and catalog.git_tracker is not None:
                        await catalog.git_tracker.capture_baseline()
                    if catalog.checkpoint_capture is not None and catalog.mode in {"plan", "auto"}:
                        await catalog.checkpoint_capture.capture_baseline()
                    tracker.reset_clock()
                    while True:
                        async for item in graph.astream(
                            current_input, config=cfg,  # type: ignore[arg-type]
                            stream_mode=["messages", "updates"], subgraphs=True,
                        ):
                            if not isinstance(item, tuple) or len(item) != 3:
                                continue
                            ns, mname, payload = item
                            if mname == "messages" and isinstance(payload, tuple):
                                meta = payload[1] if len(payload) > 1 else None
                                for ev in tracker.extract_message_events(ns, payload[0], meta):
                                    yield ev
                            elif mname == "updates" and isinstance(payload, Mapping):
                                steers = (
                                    []
                                    if ns
                                    else extract_steered_entries(payload, tracker.emitted_steers)
                                )
                                if steers:
                                    yield await self._build_steer_event(catalog, tracker, steers)
                                for ev in tracker.extract_update_events(ns, payload):
                                    yield ev
                                for art_ev in self._emit_artifacts(sid, prev_mtimes):
                                    yield art_ev
                        left = steering_queue.drain_steers(catalog.steering_inbox)
                        if not tracker.interrupted and left:
                            tracker.emitted_steers.update(i.id for i in left)
                            pins = list(dict.fromkeys(p for i in left for p in i.pinned_skills))
                            yield await self._build_steer_event(
                                catalog, tracker, [i.to_entry() for i in left]
                            )
                            current_input = {
                                "messages": [("user", i.formatted_content) for i in left],
                                **({"pinned_skills": pins} if pins else {}),
                            }
                            continue
                        break
                except Exception as exc:
                    logger.exception("agent.stream_failed", extra={
                        "event": "agent.stream_failed", "error_type": type(exc).__name__,
                        "model": creds.model, "base_url": creds.base_url, "mode": catalog.mode,
                    })
                    err_meta = (await self._build_turn_meta(catalog, tracker, with_stamp=False))[1]
                    if err_meta is not None:
                        yield err_meta
                    msg = creds.redact_secrets(str(exc))
                    yield HarnessEvent("error", {"code": "AGENT_EXECUTION_ERROR", "message": msg})
                    return
        finally:
            if (prev_cat := self._active_runs.pop(sid, None)) and (
                rem := steering_queue.drain_steers(prev_cat.steering_inbox)
            ):
                self._unconsumed_steers[sid] = rem

        if catalog.git_tracker is not None:
            await catalog.git_tracker.refresh()
        changed, meta_ev = await self._build_turn_meta(catalog, tracker, with_stamp=True)
        has_git = catalog.git_tracker is not None and catalog.git_tracker.has_changes
        git_changed = catalog.git_tracker.changed_files if has_git and catalog.git_tracker else []
        combined = sorted(set(git_changed) | set(changed))
        wt_mtime = self._artifact_store.snapshot_mtimes(sid).get(ArtifactKind.WALKTHROUGH)
        if (
            not tracker.interrupted and mode in {"auto", "plan"}
            and combined and wt_mtime == init_wt_mtime
        ):
            st = catalog.verification_tracker.stamp if catalog.verification_tracker else None
            wt_md = artifact_workflow.render_fallback_walkthrough(
                tracker.last_assistant_text, combined, st
            )
            self._artifact_store.write_artifact(sid, ArtifactKind.WALKTHROUGH, wt_md)
        for art_ev in self._emit_artifacts(sid, prev_mtimes):
            yield art_ev
        if meta_ev is not None:
            yield meta_ev
        if combined or has_git:
            yield HarnessEvent("diff_changed", {"changed_files": combined})
        if not tracker.interrupted:
            yield HarnessEvent("done", {"session_id": sid})
