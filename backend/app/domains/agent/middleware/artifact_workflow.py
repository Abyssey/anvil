"""Middleware coordinating Ask/Plan/Auto policies, HITL interrupts, checkpoints & todos."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping, Sequence
from typing import Any, NotRequired

from langchain.agents.middleware import AgentMiddleware, hook_config
from langchain.agents.middleware.types import AgentState
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.runtime import Runtime
from langgraph.types import Command, interrupt

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.cjk_guard import CjkAllowance
from backend.app.domains.agent.shell_guard import ShellAction
from backend.app.domains.artifacts.entities import ArtifactKind
from backend.app.domains.artifacts.store import ArtifactStore
from backend.app.shared import fs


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


_VERIFY_LABELS: dict[str, str] = {
    "passed": "자동 검증 통과 (`passed`)",
    "failed": "검증 실패 (`failed`)",
    "none": "별도 검증 명령 미실행 (`none`)",
    "not_needed": "검증 불필요 (`not_needed`)",
}


def render_fallback_walkthrough(
    summary: str, changed_files: Sequence[str], verification_stamp: str | None
) -> str:
    """Build a concise Korean walkthrough when file edits completed without an explicit write."""
    clean = summary.strip() or "워크스페이스 파일 변경 및 작업이 완료되었습니다."
    lines = ["# Walkthrough", "", "## 작업 요약", clean]
    if changed_files:
        lines.extend(["", "## 변경된 파일", *(f"- `{fp}`" for fp in changed_files)])
    if verification_stamp and (lbl := _VERIFY_LABELS.get(verification_stamp)):
        lines.extend(["", "## 검증 상태", f"- {lbl}"])
    return "\n".join(lines).rstrip() + "\n"


class ArtifactWorkflowMiddleware(AgentMiddleware[ArtifactWorkflowState, Any, Any]):
    """Enforce mode tool gates, governance approvals, checkpoints, and Plan review pause."""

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
            norm = fs.normalize_virtual_path(raw_fp)
            is_art = fs.has_virtual_prefix(norm, "artifacts")
            is_mem = fs.has_virtual_prefix(norm, "memories/project")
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
