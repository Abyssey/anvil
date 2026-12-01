from __future__ import annotations

import asyncio
import contextlib
import inspect
import logging
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Literal, cast

from backend.app.domains.agent.harness import DeepAgentHarness, HarnessEvent
from backend.app.domains.agent.workspace import WorkspaceInspector
from backend.app.domains.artifacts.store import ArtifactStore
from backend.app.domains.sessions import entities as e
from backend.app.domains.sessions.memory_store import ProjectMemoryStore
from backend.app.domains.sessions.repository import SessionRepository
from backend.app.shared import errors as err
from backend.app.shared.config import AppConfig
from backend.app.shared.llm_credentials import LLMCredentials
from backend.app.shared.logging import bind_log_context

logger = logging.getLogger(__name__)
_Q_DEC, _A_DEC = frozenset({"answer", "skip"}), frozenset({"approve", "revise", "deny"})
_STAMPS = frozenset({"passed", "failed", "none", "not_needed"})
_SKIP_TXT, _QA_PFX = "(건너뜀 — 추천안으로 진행)", ("Q. ", "1. Q. ", "질문 건너뜀")
_Stamp = Literal["passed", "failed", "none", "not_needed"]

def _uid() -> str:
    return uuid.uuid4().hex[:12]
def _log(event: str, *, warn: bool = False, **fields: object) -> None:
    (logger.warning if warn else logger.info)(event, extra={"event": event, **fields})
def _ans_text(ans: e.QuestionAnswer | None) -> str:
    if ans is None or ans.skipped:
        return _SKIP_TXT
    return (ans.custom_text or "").strip() or (ans.selected_option or "").strip() or _SKIP_TXT
def _format_qa(
    qs: list[e.UserQuestionItem], dec: str, ans: list[e.QuestionAnswer], fb: str | None
) -> str:
    if dec == "skip" and not ans and len(qs) > 1:
        lines = (f"{i}. {q.question}" for i, q in enumerate(qs, 1))
        return "\n".join(["질문 건너뜀 (추천안으로 진행)", *lines])
    by_q = {a.question.strip(): a for a in reversed(ans)}
    pairs = [
        (q.question, _ans_text(ans[i] if i < len(ans) else by_q.get(q.question.strip())))
        for i, q in enumerate(qs)
    ] or [(a.question, _ans_text(a)) for a in ans]
    txt = (
        f"Q. {pairs[0][0]}\nA. {pairs[0][1]}" if len(pairs) == 1
        else "\n".join(f"{i}. Q. {q}\n   A. {a}" for i, (q, a) in enumerate(pairs, 1))
    )
    return f"{txt}\n\n추가 메모: {fb.strip()}" if fb and fb.strip() else txt
def _stamp(raw: object) -> _Stamp | None:
    return raw if isinstance(raw, str) and raw in _STAMPS else None  # type: ignore[return-value]
def _slist(raw: object) -> list[str]:
    return [str(p) for p in raw if isinstance(p, str)] if isinstance(raw, list) else []
def _trace(raw: object, steps: list[e.ModelStepMetric], start: float) -> e.TurnTrace | None:
    if isinstance(raw, dict):
        with contextlib.suppress(ValueError):
            return e.TurnTrace.model_validate(raw)
        return None
    if not steps:
        return None
    dur = max(0, round((time.perf_counter() - start) * 1000))
    return e.TurnTrace(
        duration_ms=dur, input_tokens=sum(s.input_tokens for s in steps),
        output_tokens=sum(s.output_tokens for s in steps), steps=list(steps),
    )
def _apply_tool_ev(
    ev: str, d: dict[str, object], t_map: dict[str, e.ToolCallRecord], t_start: dict[str, float]
) -> None:
    if ev == "tool_start":
        tid, rp = str(d.get("id") or uuid.uuid4().hex[:8]), d.get("parent_id")
        t_start[tid] = time.perf_counter()
        t_map[tid] = e.ToolCallRecord(
            id=tid, name=str(d.get("name") or ""),
            args=dict(a) if isinstance(a := d.get("args"), dict) else {},
            subagent=s if isinstance(s := d.get("subagent"), str) else None,
            parent_id=rp if isinstance(rp, str) and rp else None,
        )
        return
    tid = str(d.get("id") or "")
    t0 = t_start.get(tid)
    dur = max(0, round((time.perf_counter() - t0) * 1000)) if t0 is not None else None
    if dur is not None:
        d["duration_ms"] = dur
    if tc := t_map.get(tid):
        if tc.parent_id and "parent_id" not in d:
            d["parent_id"] = tc.parent_id
        upd = {
            "output": str(d.get("output") or ""),
            "status": str(d.get("status") or "success"), "duration_ms": dur,
        }
        t_map[tid] = tc.model_copy(update=upd)
async def _close_raw(raw_stream: object) -> None:
    if callable(aclose := getattr(raw_stream, "aclose", None)):
        try:
            await aclose()
        except (Exception, asyncio.CancelledError, GeneratorExit):
            logger.debug("sse.raw_stream_close_failed", exc_info=True)

class SessionService:
    def __init__(
        self, *, config: AppConfig, repo: SessionRepository, artifact_store: ArtifactStore,
        workspace_inspector: WorkspaceInspector, harness: DeepAgentHarness,
        memories_root: Path | None = None,
        on_delete_session_thread: Callable[[str], Awaitable[None]] | None = None,
    ) -> None:
        self._config, self.repo, self._harness = config, repo, harness
        self._artifact_store, self._workspace_inspector = artifact_store, workspace_inspector
        self.memory_store = ProjectMemoryStore(memories_root or config.memories_root)
        self._delete_thread = on_delete_session_thread or harness.delete_thread
        self._active_runs: set[str] = set()
        self._session_locks: dict[str, asyncio.Lock] = {}
    def _guard_idle(self, sid: str, msg: str = "Session is already actively streaming.") -> None:
        if sid in self._active_runs:
            raise err.DomainError(msg, 409, "SESSION_RUNNING")
    async def _patch(self, s: e.Session, **changes: object) -> e.Session:
        return cast(e.Session, await self.repo.patch_session(s, **changes))
    async def _append_msg(
        self, sid: str, role: Literal["user", "assistant"], txt: str, **kw: object
    ) -> e.ChatMessage:
        m = e.ChatMessage(id=_uid(), session_id=sid, role=role, content=txt, **kw)  # type: ignore[arg-type]
        return await self.repo.append_message(m)
    async def _purge_session(self, sid: str) -> None:
        self._session_locks.pop(sid, None)
        await asyncio.to_thread(self._artifact_store.delete_session_artifacts, sid)
        await self._delete_thread(sid)
    async def _sync_walkthrough(self, sid: str, ws_path: str) -> None:
        diff = await self._workspace_inspector.get_diff(ws_path)
        self._artifact_store.sync_walkthrough(sid, diff.files, git_head=diff.git_head)
    async def recover_interrupted_runs(self) -> int:
        cnt = 0
        for s in await self.repo.list_sessions():
            if s.status == e.SessionStatus.RUNNING and s.id not in self._active_runs:
                await self._patch(s, status=e.SessionStatus.IDLE, pending_interrupt=None)
                cnt += 1
        if cnt:
            _log("session.recovered_stale_runs", count=cnt)
        return cnt
    async def validate_stream_start(self, session_id: str) -> e.Session:
        s = await self.repo.get_session(session_id)
        self._guard_idle(s.id)
        return s
    async def list_projects(self) -> list[e.Project]:
        if not (projects := await self.repo.list_projects()):
            return [await self.create_project(str(self._config.default_workspace_path))]
        out: list[e.Project] = []
        for p in projects:
            try:
                i = await self._workspace_inspector.validate_workspace(p.path)
                upd = {"name": i.name, "is_git_repo": i.is_git_repo, "branch": i.branch}
                out.append(p.model_copy(update=upd))
            except err.InvalidWorkspaceError as exc:
                _log("project.workspace_invalid", warn=True, project_id=p.id, detail=exc.message)
                out.append(p)
        return out
    async def create_project(self, workspace_path: str) -> e.Project:
        i = await self._workspace_inspector.validate_workspace(workspace_path)
        if ex := await self.repo.get_project_by_path(i.path):
            return ex.model_copy(update={"is_git_repo": i.is_git_repo, "branch": i.branch})
        p = e.Project(
            id=_uid(), name=i.name, path=i.path, is_git_repo=i.is_git_repo, branch=i.branch
        )
        return await self.repo.create_project(p)
    async def delete_project(self, project_id: str) -> None:
        sessions = await self.repo.list_sessions()
        if any(s.project_id == project_id and s.id in self._active_runs for s in sessions):
            raise err.DomainError("Cannot delete project while streaming.", 409, "SESSION_RUNNING")
        for sid in await self.repo.delete_project(project_id):
            await self._purge_session(sid)
        await asyncio.to_thread(self.memory_store.delete_project_dir, project_id)
    async def create_session(
        self, *, project_id: str | None = None, workspace_path: str | None = None,
        mode: e.RunMode = e.RunMode.ASK, title: str = "New Session",
    ) -> e.Session:
        ws = workspace_path or str(self._config.default_workspace_path)
        p = await (self.repo.get_project(project_id) if project_id else self.create_project(ws))
        t = title.strip() or "New Session"
        s = e.Session(id=_uid(), project_id=p.id, title=t, workspace_path=p.path, mode=mode)
        return await self.repo.create_session(s)
    async def get_session_detail(self, session_id: str) -> tuple[e.Session, list[e.ChatMessage]]:
        return await self.repo.get_session(session_id), await self.repo.list_messages(session_id)
    async def update_session(
        self, session_id: str, *, title: str | None = None,
        workspace_path: str | None = None, mode: e.RunMode | None = None,
    ) -> e.Session:
        s = await self.repo.get_session(session_id)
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
            await self.repo.delete_session(session_id)
            await self._purge_session(session_id)
    async def revert_from_message(self, session_id: str, message_id: str) -> e.RevertSessionResult:
        async with self._session_locks.setdefault(session_id, asyncio.Lock()):
            s = await self.repo.get_session(session_id)
            if s.status == e.SessionStatus.RUNNING or s.id in self._active_runs:
                raise err.DomainError("Cannot revert while streaming.", 409, "SESSION_RUNNING")
            msgs = await self.repo.list_messages(session_id)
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
            await self.repo.truncate_messages_from(s.id, msgs[s_idx].id)
            upd = await self._patch(s, status=e.SessionStatus.IDLE, pending_interrupt=None)
            await self._sync_walkthrough(s.id, s.workspace_path)
            p_msgs, more = await self.repo.list_messages_page(s.id, limit=20)
            _log(
                "session.reverted", session_id=s.id,
                from_message_id=msgs[s_idx].id, reverted_file_count=len(rev),
            )
            return e.RevertSessionResult(
                session=upd, messages=p_msgs, has_more_messages=more,
                reverted_files=rev, rewound_user_prompt=rewound,
            )
    async def _execute_sse(
        self, validate: Callable[[], Awaitable[e.Session]], creds: LLMCredentials,
        prepare: Callable[[e.Session], Awaitable[tuple[e.Session, AsyncIterator[HarnessEvent]]]],
    ) -> AsyncIterator[e.StreamEvent]:
        s = await validate()
        self._active_runs.add(s.id)
        try:
            upd, raw = await prepare(s)
            with bind_log_context(session_id=upd.id, mode=upd.mode.value, secrets=(creds.api_key,)):
                async with contextlib.aclosing(self._persist_stream(upd, raw, creds.model)) as gen:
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
            msgs = [] if seeded else await self.repo.list_messages(s.id)
            prior = [(m.role, m.content) for m in msgs]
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
    async def steer_session(
        self, session_id: str, content: str, *, pinned_skills: list[str] | None = None
    ) -> e.SteerSessionResult:
        s = await self.repo.get_session(session_id)
        if not (cleaned := content.strip()):
            raise err.DomainError("Steering content must not be empty.", 400, "EMPTY_MESSAGE")
        if s.id not in self._active_runs or (
            st := self._harness.enqueue_steer(s.id, cleaned, pinned_skills=pinned_skills)
        ) is None:
            raise err.DomainError("Session is not actively streaming.", 409, "SESSION_NOT_RUNNING")
        sid = str(getattr(st, "id", "") or _uid())
        _log("session.steered", session_id=s.id, steer_id=sid)
        return e.SteerSessionResult(accepted=True, steer_id=sid, session_id=s.id)
    async def validate_resume(self, session_id: str, decision: str) -> e.Session:
        s = await self.repo.get_session(session_id)
        self._guard_idle(s.id)
        if (p := s.pending_interrupt) is None:
            raise err.InvalidInterruptResumeError()
        if p.kind == "user_question" and decision not in _Q_DEC:
            raise err.InvalidInterruptResumeError("Question requires 'answer' or 'skip'.")
        if p.kind != "user_question" and decision not in _A_DEC:
            raise err.InvalidInterruptResumeError("Requires 'approve', 'revise', or 'deny'.")
        return s
    def stream_resume(
        self, *, session_id: str, decision: str, feedback: str | None,
        creds: LLMCredentials, answers: list[e.QuestionAnswer] | None = None,
    ) -> AsyncIterator[e.StreamEvent]:
        async def _prep(s: e.Session) -> tuple[e.Session, AsyncIterator[HarnessEvent]]:
            assert s.pending_interrupt is not None
            ans = list(answers or [])
            if s.pending_interrupt.kind == "user_question":
                await self._append_msg(
                    s.id, "user", _format_qa(s.pending_interrupt.questions, decision, ans, feedback)
                )
            upd = await self._patch(s, status=e.SessionStatus.RUNNING, pending_interrupt=None)
            return upd, self._harness.stream_resume(
                session_id=s.id, workspace_path=Path(s.workspace_path), mode=s.mode.value,
                decision=decision, feedback=feedback, creds=creds, project_id=s.project_id or s.id,
                answers=[a.model_dump() for a in ans] if ans else None,
            )
        return self._execute_sse(lambda: self.validate_resume(session_id, decision), creds, _prep)
    async def _persist_stream(
        self, session: e.Session, raw_stream: AsyncIterator[HarnessEvent], model: str = ""
    ) -> AsyncIterator[e.StreamEvent]:
        thk_p, tok_p, steps = [], [], []
        t_map: dict[str, e.ToolCallRecord] = {}
        t_start: dict[str, float] = {}
        p_int: e.PendingInterrupt | None = None
        t_cid, t_stamp, t_trace = None, None, None
        t_changed: list[str] = []
        had_err = cancelled = False
        start = time.perf_counter()
        _log("sse.start", model=model)
        def _ms() -> float:
            return round((time.perf_counter() - start) * 1000, 2)
        async def _flush(
            term: str, cid: str | None, cf: list[str],
            st: _Stamp | None, tr: e.TurnTrace | None, *, on_tr: bool = False,
        ) -> e.ChatMessage | None:
            txt, thk = "".join(tok_p).strip(), "".join(thk_p).strip()
            tools = [
                tc.model_copy(update={"status": term}) if tc.status == "running" else tc
                for tc in t_map.values()
            ]
            if txt or thk or tools or cid is not None or (on_tr and tr is not None):
                return await self._append_msg(
                    session.id, "assistant", txt, thinking=thk, tool_calls=tools,
                    checkpoint_id=cid, changed_files=list(cf), verification_stamp=st, trace=tr,
                )
            return None
        try:
            async for h_ev in raw_stream:
                d, ev = dict(h_ev.data), h_ev.event
                if ev in ("thinking", "token"):
                    (thk_p if ev == "thinking" else tok_p).append(str(d.get("text") or ""))
                elif ev == "model_step":
                    with contextlib.suppress(ValueError):
                        steps.append(e.ModelStepMetric.model_validate(d))
                elif ev in ("tool_start", "tool_end"):
                    _apply_tool_ev(ev, d, t_map, t_start)
                elif ev == "interrupt":
                    p_int = e.PendingInterrupt.model_validate(d)
                    _log("sse.interrupt", kind=p_int.kind)
                elif ev == "steer_applied":
                    scid = c if isinstance(c := d.get("segment_checkpoint_id"), str) and c else None
                    pre = await _flush(
                        "success", scid, _slist(d.get("segment_changed_files")),
                        _stamp(d.get("segment_verification_stamp")),
                        _trace(d.get("segment_trace"), steps, start), on_tr=True,
                    )
                    for col in (thk_p, tok_p, t_map, t_start, steps):
                        col.clear()
                    rm = d.get("messages")
                    um = [
                        (await self._append_msg(session.id, "user", tv)).model_dump(mode="json")
                        for it in (rm if isinstance(rm, list) else ())
                        if isinstance(it, dict) and (tv := str(it.get("content") or "").strip())
                    ]
                    flushed = pre.model_dump(mode="json") if pre else None
                    d = {"flushed_assistant": flushed, "user_messages": um}
                elif ev == "turn_meta":
                    t_cid = c if isinstance(c := d.get("checkpoint_id"), str) and c else t_cid
                    if isinstance(cf := d.get("changed_files"), list):
                        t_changed = _slist(cf)
                    t_stamp = _stamp(d.get("verification_stamp")) or t_stamp
                    if isinstance(tr := d.get("trace"), dict):
                        t_trace = _trace(tr, [], start)
                elif ev == "diff_changed":
                    await self._sync_walkthrough(session.id, session.workspace_path)
                elif ev == "error":
                    had_err = True
                    _log("sse.error", warn=True, error_code=str(d.get("code") or "AGENT_ERROR"))
                yield e.StreamEvent(event=ev, data=d)
        except (asyncio.CancelledError, GeneratorExit):
            cancelled = True
            _log("sse.cancelled", tool_count=len(t_map), duration_ms=_ms())
            raise
        except Exception:
            had_err = True
            extra = {"event": "sse.error", "tool_count": len(t_map), "duration_ms": _ms()}
            logger.error("sse.error", exc_info=True, extra=extra)
            raise
        finally:
            async def _cleanup() -> e.SessionStatus:
                await _close_raw(raw_stream)
                cid, changed = t_cid, t_changed
                if cid is None:
                    rec_cid, rec_cf = await self._harness.finalize_pending_capture(session.id)
                    if rec_cid is not None:
                        cid, changed = rec_cid, rec_cf
                term = "cancelled" if cancelled else ("error" if had_err else "success")
                await _flush(term, cid, changed, t_stamp, t_trace or _trace(None, steps, start))
                for u in self._harness.pop_unconsumed_steers(session.id) or ():
                    if txt := str(getattr(u, "raw_content", "") or "").strip():
                        await self._append_msg(session.id, "user", txt)
                nst = (
                    e.SessionStatus.IDLE if cancelled
                    else e.SessionStatus.AWAITING_APPROVAL if p_int
                    else e.SessionStatus.ERROR if had_err else e.SessionStatus.IDLE
                )
                await self.repo.patch_session(
                    session.id, status=nst, pending_interrupt=None if cancelled else p_int
                )
                return nst
            st = await asyncio.shield(_cleanup())
            _log("sse.complete", status=st.value, tool_count=len(t_map), duration_ms=_ms())
