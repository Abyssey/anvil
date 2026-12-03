from __future__ import annotations

import inspect
import logging
import re
import time
import uuid
from collections import OrderedDict
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable, Mapping, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, NotRequired

import aiosqlite
from deepagents import create_deep_agent
from deepagents.middleware.filesystem import FilesystemPermission
from langchain.agents.middleware import AgentMiddleware, TodoListMiddleware, hook_config
from langchain.agents.middleware.types import AgentState
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.tools import StructuredTool
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.runtime import Runtime
from langgraph.types import Command, interrupt
from pydantic import BaseModel, Field

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.checkpoints import CheckpointCapture, TurnCheckpointStore
from backend.app.domains.agent.cjk_guard import CjkAllowance, CjkStreamSanitizer
from backend.app.domains.agent.middleware import (
    git_evidence,
    language_guard,
    model_retries,
    run_prompt,
    subdir_agents,
    tool_errors,
    verification,
)
from backend.app.domains.agent.model_adapter import ModelFactory
from backend.app.domains.agent.run_backends import DynamicGuardedShellBackend, DynamicRunBackend
from backend.app.domains.agent.shell_guard import ShellAction, ShellGuard
from backend.app.domains.agent.subagents import build_subagents
from backend.app.domains.artifacts.entities import ArtifactKind
from backend.app.domains.artifacts.store import ArtifactStore
from backend.app.shared.config import AppConfig, normalize_sqlite_journal_mode
from backend.app.shared.errors import PathEscapeError
from backend.app.shared.llm_credentials import LLMCredentials

logger = logging.getLogger(__name__)
_ASK_PERMS = [FilesystemPermission(operations=["write"], paths=["/**"], mode="deny")]
_REC_RE = re.compile(r"^\s*\(recommended\)\s*", re.IGNORECASE)
_SKIPPED = "(skipped — use recommended default)"
_ASK_DESC = (
    "Pause and ask 1-5 concise single-choice clarifying questions. Put the recommended "
    "choice first (`recommended=true`) and omit 'Other' (added automatically by the UI)."
)


class AskUserOptionInput(BaseModel):
    label: str = Field(min_length=1)
    description: str | None = None
    recommended: bool = False
class AskUserQuestionInput(BaseModel):
    question: str = Field(min_length=1)
    options: list[AskUserOptionInput] = Field(min_length=2, max_length=6)
class AskUserArgs(BaseModel):
    questions: list[AskUserQuestionInput] = Field(min_length=1, max_length=5)


def _pick_answer(idx: int, qt: str, answers: Sequence[object]) -> str:
    cand = answers[idx] if idx < len(answers) and isinstance(answers[idx], Mapping) else next(
        (
            c for c in answers
            if isinstance(c, Mapping) and str(c.get("question") or "").strip() == qt
        ),
        None,
    )
    if not isinstance(cand, Mapping) or cand.get("skipped"):
        return _SKIPPED
    ct = str(cand.get("custom_text") or "").strip()
    return ct or str(cand.get("selected_option") or "").strip() or _SKIPPED

def _ask_user_impl(questions: list[AskUserQuestionInput]) -> str:
    norm: list[dict[str, object]] = []
    for item in questions:
        opts, rec_seen = [], False
        for opt in item.options:
            raw = opt.label.strip()
            is_rec = (opt.recommended or bool(_REC_RE.match(raw))) and not rec_seen
            rec_seen = rec_seen or is_rec
            entry: dict[str, object] = {
                "label": _REC_RE.sub("", raw).strip() or raw, "recommended": is_rec
            }
            if desc := (opt.description or "").strip():
                entry["description"] = desc
            opts.append(entry)
        norm.append({"question": item.question.strip(), "options": opts})
    summary = str(norm[0]["question"]) if norm else "Clarification required"
    resumed = interrupt({"kind": "user_question", "summary": summary, "questions": norm})
    if not isinstance(resumed, Mapping):
        return f"User response: {resumed}"
    raw_ans, fb = resumed.get("answers"), str(resumed.get("feedback") or "").strip()
    answers: Sequence[object] = raw_ans if isinstance(raw_ans, list) else ()
    if str(resumed.get("decision") or "answer").lower() == "skip" and not answers:
        note = "User skipped the clarifying questions. Proceed using your recommended defaults."
        return f"{note}\nAdditional note: {fb}" if fb else note
    lines = ["User answered clarifying questions:"]
    for idx, q in enumerate(norm):
        qt = str(q.get("question") or "")
        lines.extend((f"{idx + 1}. Q: {qt}", f"   A: {_pick_answer(idx, qt, answers)}"))
    return "\n".join([*lines, *([f"Additional feedback: {fb}"] if fb else [])])


class ArtifactWorkflowState(AgentState[Any]):
    plan_approved: NotRequired[bool]

def _approve_shell(cat: rc.RunCatalog, cmd: str, reason: str, summary: str) -> bool:
    p = {"kind": "shell_approval", "command": cmd, "workspace": str(cat.workspace_path)}
    dec = interrupt({**p, "reason": reason, "summary": summary})
    return isinstance(dec, Mapping) and dec.get("decision") == "approve"

def _last_ai_text(state: Mapping[str, Any], alw: CjkAllowance | None) -> str:
    for m in reversed(state.get("messages", [])):
        if (
            isinstance(m, AIMessage) and isinstance(m.content, str)
            and (t := m.content.strip())
            and (cleaned := (alw.strip_unallowed_cjk(t).strip() if alw else t))
        ):
            return cleaned
    return ""


class ArtifactWorkflowMiddleware(AgentMiddleware[ArtifactWorkflowState, Any, Any]):
    state_schema = ArtifactWorkflowState
    def __init__(self, *, artifact_store: ArtifactStore) -> None:
        self._store = artifact_store

    async def awrap_tool_call(
        self, request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        if (cat := rc.RunContext.current_or_none()) is None:
            return await handler(request)
        tname, args = str(request.tool_call.get("name") or ""), request.tool_call.get("args") or {}
        approved = bool(request.state.get("plan_approved"))
        if cat.mode == "ask" and tname in rc.ASK_BLOCKED_TOOLS:
            return rc.tool_err(
                request,
                f"Tool '{tname}' is disabled in Ask mode (strictly read-only). "
                "Switch to Plan or Auto mode to create or modify files.",
            )
        if tname == "task":
            sub_t = str(args.get("subagent_type") or "").strip()
            allowed_subs = (
                {"explorer", "reviewer"}
                if cat.mode == "auto" or (cat.mode == "plan" and approved)
                else {"explorer"}
            )
            if sub_t not in allowed_subs:
                opts = ", ".join(f"'{s}'" for s in sorted(allowed_subs))
                return rc.tool_err(
                    request, f"Subagent '{sub_t}' is unavailable in this mode (allowed: {opts})."
                )
        if tname == "write_todos":
            if cat.mode == "plan" and not approved:
                return rc.tool_err(
                    request,
                    "Plan approval required before tracking todos. "
                    "Write /artifacts/implementation_plan.md first.",
                )
            res = await handler(request)
            if isinstance(todos := args.get("todos"), list):
                md = self._store.render_todos_markdown([t for t in todos if isinstance(t, Mapping)])
                self._store.write_artifact(cat.session_id, ArtifactKind.TASK, md)
            return res
        if tname in rc.WS_MUTATING_TOOLS:
            raw_fp = str(args.get("file_path") or "")
            norm = rc.normalize_virtual_path(raw_fp)
            is_art = rc.has_virtual_prefix(norm, "artifacts")
            is_mem = rc.has_virtual_prefix(norm, "memories/project")
            if cat.mode == "plan" and not approved and (
                tname == "delete" or norm != "/artifacts/implementation_plan.md"
            ):
                lbl = "updating project memory" if is_mem else "editing workspace files"
                hint = "Write /artifacts/implementation_plan.md first."
                return rc.tool_err(request, f"Plan approval required before {lbl}. {hint}")
            if not is_art and not is_mem and cat.shell_guard.is_verifier_rule_path(norm):
                reason = "Modifying verification or governance files requires user approval."
                if not _approve_shell(cat, f"{tname} {norm}", reason, f"Approve modifying: {norm}"):
                    return rc.tool_err(request, f"Modification of governance file denied: {norm}")
            if cat.checkpoint_capture is not None and cat.mode in {"plan", "auto"} and raw_fp:
                await cat.checkpoint_capture.snapshot_before_write(raw_fp)
        elif tname == "execute":
            cmd = str(args.get("command") or "")
            if cat.mode == "plan" and not approved:
                return rc.tool_err(
                    request, "Plan approval required before executing shell commands."
                )
            verdict = cat.shell_guard.evaluate(cmd, cat.mode, plan_approved=approved)
            if verdict.action == ShellAction.BLOCK:
                return rc.tool_err(request, f"Command blocked: {verdict.reason}")
            if verdict.action == ShellAction.REQUIRE_APPROVAL and not _approve_shell(
                cat, cmd, verdict.reason, f"Approve shell command: {cmd}"
            ):
                return rc.tool_err(request, f"Shell command denied by user: {cmd}")
        res = await handler(request)
        if tname in rc.ALL_MUTATING_TOOLS and cat.git_tracker is not None:
            await cat.git_tracker.refresh()
        return res

    @hook_config(can_jump_to=["model"])
    async def aafter_agent(
        self, state: ArtifactWorkflowState, runtime: Runtime[Any]
    ) -> dict[str, Any] | None:
        if (cat := rc.RunContext.current_or_none()) is None:
            return None
        if cat.mode == "plan" and not state.get("plan_approved", False):
            if not (cat.artifacts_dir / "implementation_plan.md").is_file():
                fb = _last_ai_text(state, cat.cjk_allowance) or "# Implementation Plan\nPending."
                self._store.write_artifact(cat.session_id, ArtifactKind.IMPLEMENTATION_PLAN, fb)
            res = interrupt({
                "kind": "plan_review", "artifact_kind": ArtifactKind.IMPLEMENTATION_PLAN.value,
                "summary": "Review implementation_plan.md and click Proceed or request changes.",
            })
            if (dec := res.get("decision") if isinstance(res, Mapping) else None) == "deny":
                return None
            approved = dec == "approve"
            fb = str(res.get("feedback") or "") if isinstance(res, Mapping) else ""
            msg = (
                "Plan approved. Implement, verify, and update /artifacts/walkthrough.md "
                "in Korean (한국어)."
                if approved
                else f"Plan revision requested: {fb or 'Revise plan.'}. "
                "Update /artifacts/implementation_plan.md in Korean (한국어)."
            )
            return {"plan_approved": approved, "messages": [HumanMessage(msg)], "jump_to": "model"}
        return None


@dataclass(frozen=True)
class SteerItem:
    id: str
    raw_content: str
    pinned_skills: tuple[str, ...] = ()
    @property
    def formatted_content(self) -> str:
        if not self.pinned_skills:
            return self.raw_content
        refs = ", ".join(f"`/skills/{s}/SKILL.md`" for s in self.pinned_skills)
        return f"[Pinned skills: {refs}]\n\n{self.raw_content}"
    def to_entry(self) -> dict[str, Any]:
        return {
            "id": self.id, "content": self.raw_content, "pinned_skills": list(self.pinned_skills)
        }

def _drain_steers(inbox: list[SteerItem] | None) -> list[SteerItem]:
    out = list(inbox or ())
    if inbox:
        inbox.clear()
    return out


class SteeringQueueMiddleware(AgentMiddleware):
    async def abefore_model(
        self, state: AgentState[Any], runtime: Runtime[Any]
    ) -> dict[str, Any] | None:
        cat = rc.RunContext.current_or_none()
        if cat is None or not (drained := _drain_steers(cat.steering_inbox)):
            return None
        pins = list(dict.fromkeys([
            *(state.get("pinned_skills") or []), *(p for i in drained for p in i.pinned_skills)
        ]))
        msgs = [
            HumanMessage(content=i.formatted_content, additional_kwargs={"lc_steer": i.to_entry()})
            for i in drained
        ]
        return {"messages": msgs, **({"pinned_skills": pins} if pins else {})}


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


@dataclass(frozen=True)
class HarnessEvent:
    event: str
    data: dict[str, Any] = field(default_factory=dict)


class DeepAgentHarness:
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
        self._unconsumed_steers: dict[str, list[SteerItem]] = {}

    def pop_unconsumed_steers(self, session_id: str) -> list[SteerItem]:
        return self._unconsumed_steers.pop(session_id, [])
    def enqueue_steer(
        self, session_id: str, content: str, *, pinned_skills: list[str] | None = None
    ) -> SteerItem | None:
        if (cat := self._active_runs.get(session_id)) is None or cat.steering_inbox is None:
            return None
        if cat.cjk_allowance is not None:
            cat.cjk_allowance.absorb_user_text(content)
        pins = tuple(s.strip() for s in (pinned_skills or ()) if isinstance(s, str) and s.strip())
        item = SteerItem(id=uuid.uuid4().hex[:12], raw_content=content, pinned_skills=pins)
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
                for r, t in pm if not has_cp and t.strip()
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

    async def _execute_stream(
        self, sid: str, workspace_path: Path, mode: str, creds: LLMCredentials,
        project_id: str | None, cjk_texts: Iterable[str], graph_input: dict[str, Any] | Command,
    ) -> AsyncIterator[HarnessEvent]:
        cache_key = (creds.cache_fingerprint(), mode)
        if (graph := self._graphs.get(cache_key)) is not None:
            self._graphs.move_to_end(cache_key)
        else:
            model, is_ask = self._model_factory.build(creds), mode == "ask"
            b_dir, g_dir = self._config.bundled_skills_dir, self._global_skills_dir
            backend = (
                DynamicRunBackend(b_dir, global_skills_dir=g_dir, read_only_workspace=True)
                if is_ask else DynamicGuardedShellBackend(b_dir, global_skills_dir=g_dir)
            )
            ask_tool = StructuredTool.from_function(
                func=_ask_user_impl, name="ask_user", description=_ASK_DESC, args_schema=AskUserArgs
            )
            mem_mw = run_prompt.DynamicMemoryMiddleware(
                backend=backend, sources=list(run_prompt.PROJECT_MEMORY_SOURCES),
                add_cache_control=True, system_prompt=run_prompt.PROJECT_MEMORY_SYSTEM_PROMPT,
            )
            graph = create_deep_agent(
                model=model, tools=[ask_tool], backend=backend,
                permissions=_ASK_PERMS if is_ask else None, skills=["/skills/"],
                subagents=build_subagents(mode=mode, model=model), checkpointer=self._checkpointer,
                middleware=[
                    *(() if is_ask else (TodoListMiddleware(),)),
                    SteeringQueueMiddleware(),
                    run_prompt.RunPromptMiddleware(mode), mem_mw, self._subdir_mw,
                    language_guard.LanguageGuardMiddleware(), tool_errors.ToolErrorMiddleware(),
                    model_retries.ModelRetryMiddleware(),
                    *(() if is_ask else (verification.VerificationLoopMiddleware(),)),
                    ArtifactWorkflowMiddleware(artifact_store=self._artifact_store),
                ],
            )
            self._graphs[cache_key] = graph
            while len(self._graphs) > self._max_cached_graphs:
                self._graphs.popitem(last=False)
            info = {"event": "agent.graph_built", "model": creds.model, "base_url": creds.base_url}
            logger.info(
                "agent.graph_built", extra={**info, "mode": mode, "cache_fingerprint": cache_key[0]}
            )
        mem_dir: Path | None = None
        if project_id and project_id.strip():
            if not (safe_id := Path(project_id).name) or safe_id in {".", ".."}:
                raise PathEscapeError(project_id)
            projects_root = (self._memories_root / "projects").resolve()
            mem_dir = rc.resolve_confined(projects_root, safe_id, reject_root=True)
        ws, alw = workspace_path.resolve(), CjkAllowance()
        for txt in cjk_texts:
            if txt and txt.strip():
                alw.absorb_user_text(txt)
        is_coding = mode in {"plan", "auto"}
        catalog = rc.RunCatalog(
            session_id=sid, project_id=project_id or "", workspace_path=ws, mode=mode,
            artifacts_dir=self._artifact_store.session_dir(sid), project_memory_dir=mem_dir,
            shell_guard=self._shell_guard, secret_values=(creds.api_key,),
            git_tracker=git_evidence.GitEvidenceTracker(workspace_path=ws) if is_coding else None,
            checkpoint_capture=self._checkpoint_store.new_capture(sid, ws) if is_coding else None,
            verification_tracker=verification.VerificationTracker() if is_coding else None,
            steering_inbox=[], cjk_allowance=alw, soft_step_limit=self._config.soft_step_limit,
        )
        cfg = {
            "configurable": {"thread_id": sid}, "recursion_limit": self._config.max_recursion_limit
        }
        prev_mtimes = self._artifact_store.snapshot_mtimes(sid)
        self._unconsumed_steers.pop(sid, None)
        self._active_runs[sid] = catalog
        if catalog.checkpoint_capture is not None:
            self._active_captures[sid] = catalog.checkpoint_capture
        think_san, tok_san = CjkStreamSanitizer(alw), CjkStreamSanitizer(alw)
        interrupted, step_idx, seg_start = False, 0, time.perf_counter()
        ns_starts: dict[tuple[Any, ...], float] = {(): seg_start}
        seg_steps: list[dict[str, Any]] = []
        active_tasks: dict[str, str] = {}
        ns_map: dict[tuple[Any, ...], tuple[str, str | None]] = {}
        emitted_steers: set[str] = set()
        current_input: dict[str, Any] | Command = graph_input

        def _sub(
            ns: tuple[Any, ...], meta: Mapping[str, Any] | None = None
        ) -> tuple[str | None, str | None]:
            if meta is not None:
                ns_starts.setdefault(ns, time.perf_counter())
                p = meta.get("lc_subagent_tool_call_id")
                pid = p if isinstance(p, str) and p else None
                a = meta.get("lc_agent_name")
                ag = a if isinstance(a, str) and a else active_tasks.get(pid or "", "")
                if ns and (ag or pid):
                    ns_map[ns] = (ag or str(ns[0]).split(":", 1)[0] or "subagent", pid)
            if not ns:
                return None, None
            if ns in ns_map:
                return ns_map[ns]
            if len(active_tasks) == 1:
                tid, tname = next(iter(active_tasks.items()))
                return tname, tid
            return str(ns[0]).split(":", 1)[0] or str(ns[0]), None

        def _summary() -> tuple[str | None, dict[str, Any] | None]:
            stamp = catalog.verification_tracker.stamp if catalog.verification_tracker else None
            if not seg_steps:
                return stamp, None
            return stamp, {
                "duration_ms": max(0, round((time.perf_counter() - seg_start) * 1000)),
                "input_tokens": sum(int(s.get("input_tokens") or 0) for s in seg_steps),
                "output_tokens": sum(int(s.get("output_tokens") or 0) for s in seg_steps),
                "steps": list(seg_steps),
            }
        async def _turn_meta(*, with_stamp: bool) -> tuple[list[str], HarnessEvent | None]:
            cap = catalog.checkpoint_capture
            if cap is not None:
                self._active_captures.pop(sid, None)
            cid, changed = await cap.finalize() if cap is not None else (None, [])
            stamp, tr = _summary()
            if cid is None and tr is None and not (with_stamp and stamp and stamp != "not_needed"):
                return changed, None
            return changed, HarnessEvent("turn_meta", {
                "checkpoint_id": cid, "changed_files": changed,
                "verification_stamp": stamp, "trace": tr,
            })
        async def _steer_ev(entries: list[dict[str, Any]]) -> HarnessEvent:
            nonlocal seg_start
            stamp, tr = _summary()
            cap = catalog.checkpoint_capture
            cid, changed = await cap.rotate_segment() if cap else (None, [])
            seg_steps.clear()
            seg_start = time.perf_counter()
            ns_starts.clear()
            ns_starts[()] = seg_start
            return HarnessEvent("steer_applied", {
                "messages": entries, "segment_checkpoint_id": cid, "segment_changed_files": changed,
                "segment_verification_stamp": stamp, "segment_trace": tr,
            })

        def _update_evs(ns: tuple[Any, ...], payload: Mapping[str, Any]) -> list[HarnessEvent]:
            nonlocal interrupted, step_idx
            if "__interrupt__" in payload:
                raw_i = payload["__interrupt__"]
                if (
                    isinstance(raw_i, tuple | list) and raw_i
                    and isinstance(val := getattr(raw_i[0], "value", raw_i[0]), Mapping)
                ):
                    interrupted = True
                    return [HarnessEvent("interrupt", dict(val))]
                return []
            sub_lbl, pid = _sub(ns)
            extra = {k: v for k, v in (("subagent", sub_lbl), ("parent_id", pid)) if v}
            evs: list[HarnessEvent] = []
            if isinstance(m_upd := payload.get("model"), Mapping):
                now = time.perf_counter()
                step_ms = max(0, round((now - ns_starts.get(ns, seg_start)) * 1000))
                ns_starts[ns], t_starts = now, []
                for msg in m_upd.get("messages") or []:
                    step_idx += 1
                    in_tok, out_tok = _token_usage(msg)
                    raw_tcs = getattr(msg, "tool_calls", None) or []
                    tcs = [c for c in raw_tcs if isinstance(c, Mapping)]
                    step_thk = _extract_thinking(msg, alw)
                    step_d = {
                        "step_index": step_idx, "duration_ms": step_ms, "subagent": sub_lbl,
                        "input_tokens": in_tok, "output_tokens": out_tok,
                        "has_thinking": bool(step_thk) or _has_thinking(msg),
                        "thinking": step_thk,
                        "tool_names": [str(tc["name"]) for tc in tcs if tc.get("name")],
                        "tool_call_ids": [str(tc["id"]) for tc in tcs if tc.get("id")],
                    }
                    seg_steps.append(step_d)
                    evs.append(HarnessEvent("model_step", step_d))
                    for tc in tcs:
                        tid, tname = str(tc.get("id") or ""), str(tc.get("name") or "")
                        targs = dict(ra) if isinstance(ra := tc.get("args"), Mapping) else {}
                        if not ns and tname == "task" and tid:
                            active_tasks[tid] = str(targs.get("subagent_type") or "subagent")
                        t_starts.append(HarnessEvent(
                            "tool_start", {"id": tid, "name": tname, "args": targs, **extra}
                        ))
                evs.extend(t_starts)
            if isinstance(t_upd := payload.get("tools"), Mapping):
                for msg in t_upd.get("messages") or []:
                    tid = str(getattr(msg, "tool_call_id", "") or "")
                    name = str(getattr(msg, "name", "") or "")
                    if not ns:
                        active_tasks.pop(tid, None)
                    rc_val, lim = getattr(msg, "content", ""), (16000 if name == "task" else 4000)
                    out = (rc_val if isinstance(rc_val, str) else str(rc_val))[:lim]
                    st = str(getattr(msg, "status", "success") or "success")
                    evs.append(HarnessEvent(
                        "tool_end", {"id": tid, "name": name, "status": st, "output": out, **extra}
                    ))
                if isinstance(todos := t_upd.get("todos"), list):
                    evs.append(HarnessEvent("todo_update", {"todos": todos}))
                ns_starts[ns] = time.perf_counter()
            return evs

        try:
            async with rc.RunContext.activate(catalog):
                try:
                    if isinstance(graph_input, dict) and catalog.git_tracker is not None:
                        await catalog.git_tracker.capture_baseline()
                    if catalog.checkpoint_capture is not None and catalog.mode in {"plan", "auto"}:
                        await catalog.checkpoint_capture.capture_baseline()
                    seg_start = time.perf_counter()
                    ns_starts[()] = seg_start
                    while True:
                        async for item in graph.astream(
                            current_input, config=cfg,  # type: ignore[arg-type]
                            stream_mode=["messages", "updates"], subgraphs=True,
                        ):
                            if not isinstance(item, tuple) or len(item) != 3:
                                continue
                            ns, mname, payload = item
                            if mname == "messages" and isinstance(payload, tuple):
                                m1 = payload[1] if len(payload) > 1 else None
                                sub_n = _sub(ns, m1 if isinstance(m1, Mapping) else {})[0]
                                for ev in _chunk_events(payload[0], sub_n, think_san, tok_san):
                                    yield ev
                            elif mname == "updates" and isinstance(payload, Mapping):
                                steered = [] if ns else _steered_entries(payload, emitted_steers)
                                if steered:
                                    yield await _steer_ev(steered)
                                for ev in _update_evs(ns, payload):
                                    yield ev
                                for art_ev in self._emit_artifacts(sid, prev_mtimes):
                                    yield art_ev
                        if not interrupted and (left := _drain_steers(catalog.steering_inbox)):
                            emitted_steers.update(i.id for i in left)
                            pins = list(dict.fromkeys(p for i in left for p in i.pinned_skills))
                            yield await _steer_ev([i.to_entry() for i in left])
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
                    if (err_meta := (await _turn_meta(with_stamp=False))[1]) is not None:
                        yield err_meta
                    msg = creds.redact_secrets(str(exc))
                    yield HarnessEvent("error", {"code": "AGENT_EXECUTION_ERROR", "message": msg})
                    return
        finally:
            if (prev_cat := self._active_runs.pop(sid, None)) and (
                rem := _drain_steers(prev_cat.steering_inbox)
            ):
                self._unconsumed_steers[sid] = rem

        for art_ev in self._emit_artifacts(sid, prev_mtimes):
            yield art_ev
        changed, meta_ev = await _turn_meta(with_stamp=True)
        if meta_ev is not None:
            yield meta_ev
        has_git = catalog.git_tracker is not None and catalog.git_tracker.has_changes
        git_changed = catalog.git_tracker.changed_files if has_git and catalog.git_tracker else []
        if (combined := sorted(set(git_changed) | set(changed))) or has_git:
            yield HarnessEvent("diff_changed", {"changed_files": combined})
        if not interrupted:
            yield HarnessEvent("done", {"session_id": sid})


def _chunk_events(
    chunk: object, sub: str | None, think_s: CjkStreamSanitizer, tok_s: CjkStreamSanitizer
) -> list[HarnessEvent]:
    if sub is not None:
        return []
    ak = getattr(chunk, "additional_kwargs", None)
    pairs: list[tuple[str, object, CjkStreamSanitizer]] = (
        [("thinking", ak.get("reasoning_content"), think_s)] if isinstance(ak, Mapping) else []
    )
    if getattr(chunk, "type", "") == "AIMessageChunk":
        c = getattr(chunk, "content", None)
        blocks: Sequence[object] = (
            [{"type": "text", "text": c}]
            if isinstance(c, str) else (c if isinstance(c, list) else ())
        )
        for b in blocks:
            if isinstance(b, Mapping):
                bt = str(b.get("type") or "")
                if bt in {"thinking", "reasoning"}:
                    pairs.append(("thinking", b.get("thinking") or b.get("text"), think_s))
                elif bt == "text":
                    pairs.append(("token", b.get("text"), tok_s))
    return [
        HarnessEvent(k, {"text": cl})
        for k, raw, s in pairs if isinstance(raw, str) and raw and (cl := s.sanitize(raw))
    ]

def _token_usage(msg: object) -> tuple[int, int]:
    um = getattr(msg, "usage_metadata", None)
    if isinstance(um, Mapping) and (
        isinstance(um.get("input_tokens"), int) or isinstance(um.get("output_tokens"), int)
    ):
        return int(um.get("input_tokens") or 0), int(um.get("output_tokens") or 0)
    rm = getattr(msg, "response_metadata", None)
    tu = (rm.get("token_usage") or rm.get("usage")) if isinstance(rm, Mapping) else None
    if not isinstance(tu, Mapping):
        return 0, 0
    return (
        int(tu.get("prompt_tokens") or tu.get("input_tokens") or 0),
        int(tu.get("completion_tokens") or tu.get("output_tokens") or 0),
    )

def _extract_thinking(msg: object, alw: CjkAllowance | None) -> str:
    ak, c = getattr(msg, "additional_kwargs", None), getattr(msg, "content", None)
    parts: list[str] = []
    if isinstance(ak, Mapping) and isinstance(rt := ak.get("reasoning_content"), str) and rt:
        parts.append(rt)
    if isinstance(c, list):
        for b in c:
            if (
                isinstance(b, Mapping)
                and b.get("type") in {"thinking", "reasoning"}
                and isinstance(bt := (b.get("thinking") or b.get("text")), str)
                and bt
            ):
                parts.append(bt)
    raw = "\n".join(parts).strip()
    return (alw.strip_unallowed_cjk(raw).strip() if alw else raw)[:4000] if raw else ""

def _has_thinking(msg: object) -> bool:
    ak, c = getattr(msg, "additional_kwargs", None), getattr(msg, "content", None)
    if isinstance(ak, Mapping) and ak.get("reasoning_content"):
        return True
    return isinstance(c, list) and any(
        isinstance(b, Mapping) and b.get("type") in {"thinking", "reasoning"} for b in c
    )

def _steered_entries(payload: Mapping[str, Any], emitted: set[str]) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    for upd in payload.values():
        msgs = upd.get("messages") if isinstance(upd, Mapping) else None
        for msg in msgs if isinstance(msgs, list | tuple) else ():
            ak = getattr(msg, "additional_kwargs", None)
            if (
                isinstance(ak, Mapping)
                and isinstance(e := ak.get("lc_steer"), Mapping)
                and (sid := str(e.get("id") or ""))
                and sid not in emitted
            ):
                emitted.add(sid)
                entries.append(dict(e))
    return entries
