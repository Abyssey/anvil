"""Middleware coordinating Ask/Plan/Auto policies, HITL interrupts, checkpoints & todos."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Mapping, Sequence
from datetime import UTC, datetime
from typing import Any, NotRequired

from langchain.agents.middleware import AgentMiddleware, hook_config
from langchain.agents.middleware.types import AgentState
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.runtime import Runtime
from langgraph.types import Command, interrupt

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.artifacts.entities import ArtifactKind
from backend.app.domains.agent.artifacts.store import ArtifactStore
from backend.app.domains.agent.sandbox.cjk_guard import CjkAllowance
from backend.app.domains.agent.sandbox.shell_guard import ShellAction
from backend.app.shared import fs


class ArtifactWorkflowState(AgentState[Any]):
    plan_approved: NotRequired[bool]


def _request_approval(
    cat: rc.RunCatalog, *, kind: str, command: str, reason: str, summary: str
) -> bool:
    p = {"kind": kind, "command": command, "workspace": str(cat.workspace_path)}
    dec = interrupt({**p, "reason": reason, "summary": summary})
    choice = str(dec.get("decision") or "").strip().lower() if isinstance(dec, Mapping) else ""
    if choice == "approve_session":
        cat.session_auto_approved[0] = True
        return True
    return choice == "approve"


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
    """Build a concise timestamped Korean turn section for `walkthrough.md`."""
    clean = summary.strip() or "워크스페이스 파일 변경 및 작업이 완료되었습니다."
    stamp = datetime.now(UTC).strftime("%Y-%m-%d %H:%M UTC")
    lines = [f"## 작업 요약 ({stamp})", clean]
    if changed_files:
        lines.extend(["", "### 변경된 파일", *(f"- `{fp}`" for fp in changed_files)])
    if verification_stamp and (lbl := _VERIFY_LABELS.get(verification_stamp)):
        lines.extend(["", "### 검증 상태", f"- {lbl}"])
    return "\n".join(lines).rstrip() + "\n"


def _read_plan_text(cat: rc.RunCatalog) -> str | None:
    p = cat.artifacts_dir / "implementation_plan.md"
    return p.read_text("utf-8", errors="replace") if p.is_file() else None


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
        eff_mode = cat.effective_mode
        approved = bool(request.state.get("plan_approved"))
        if eff_mode == "ask" and tname in rc.ASK_BLOCKED_TOOLS:
            return rc.tool_err(
                request,
                f"Tool '{tname}' is disabled in Ask mode (strictly read-only). "
                "Switch to Approve or Auto mode to create or modify files.",
            )
        if tname == "task":
            sub_t = str(args.get("subagent_type") or "").strip()
            allowed_subs = (
                {"explorer", "reviewer"}
                if eff_mode in {"approve", "auto"} or (eff_mode == "plan" and approved)
                else {"explorer"}
            )
            if sub_t not in allowed_subs:
                opts = ", ".join(f"'{s}'" for s in sorted(allowed_subs))
                return rc.tool_err(
                    request, f"Subagent '{sub_t}' is unavailable in this mode (allowed: {opts})."
                )
        if tname == "write_todos":
            if eff_mode == "plan" and not approved:
                return rc.tool_err(
                    request,
                    "Plan approval required before tracking todos. "
                    "Write /artifacts/implementation_plan.md first.",
                )
            res = await handler(request)
            if isinstance(todos := args.get("todos"), list):
                md = self._store.render_todos_markdown([t for t in todos if isinstance(t, Mapping)])
                await asyncio.to_thread(
                    self._store.write_artifact, cat.session_id, ArtifactKind.TASK, md
                )
            return res
        prev_plan_snapshot: str | None = None
        if tname in rc.WS_MUTATING_TOOLS:
            raw_fp = str(args.get("file_path") or "")
            norm = fs.normalize_virtual_path(raw_fp)
            is_art = fs.has_virtual_prefix(norm, "artifacts")
            is_mem = fs.has_virtual_prefix(norm, "memories/project")
            if is_art and (tname == "delete" or norm not in fs.CANONICAL_ARTIFACT_PATHS):
                return rc.tool_err(
                    request,
                    "Only canonical workflow artifacts (/artifacts/implementation_plan.md, "
                    "/artifacts/task.md, /artifacts/walkthrough.md) may be updated under "
                    "/artifacts/. Save user/project files inside the workspace root '/' "
                    f"(Active Workspace Path: {cat.workspace_path}) instead.",
                )
            if eff_mode == "plan" and not approved and (
                tname == "delete" or norm != "/artifacts/implementation_plan.md"
            ):
                lbl = "updating project memory" if is_mem else "editing workspace files"
                hint = "Write /artifacts/implementation_plan.md first."
                return rc.tool_err(request, f"Plan approval required before {lbl}. {hint}")
            if not is_art and not is_mem and cat.shell_guard.is_verifier_rule_path(norm):
                reason = "Modifying verification or governance files requires user approval."
                if not _request_approval(
                    cat,
                    kind="shell_approval",
                    command=f"{tname} {norm}",
                    reason=reason,
                    summary=f"Approve modifying: {norm}",
                ):
                    return rc.tool_err(request, f"Modification of governance file denied: {norm}")
            elif (
                eff_mode == "approve"
                and not is_art
                and not _request_approval(
                    cat,
                    kind="file_approval",
                    command=f"{tname} {norm}",
                    reason="File modifications require approval in Ask before edits mode.",
                    summary=f"Approve file edit: {norm}",
                )
            ):
                return rc.tool_err(request, f"File modification denied by user: {norm}")
            eff_after_approval = cat.effective_mode
            if (
                cat.checkpoint_capture is not None
                and eff_after_approval in {"approve", "plan", "auto"}
                and raw_fp
            ):
                await cat.checkpoint_capture.snapshot_before_write(raw_fp)
            if is_art and norm == "/artifacts/implementation_plan.md" and tname != "delete":
                prev_plan_snapshot = await asyncio.to_thread(_read_plan_text, cat)
        elif tname == "execute":
            cmd = str(args.get("command") or "")
            if eff_mode == "plan" and not approved:
                return rc.tool_err(
                    request, "Plan approval required before executing shell commands."
                )
            verdict = cat.shell_guard.evaluate(cmd, eff_mode, plan_approved=approved)
            if verdict.action == ShellAction.BLOCK:
                return rc.tool_err(request, f"Command blocked: {verdict.reason}")
            if verdict.action == ShellAction.REQUIRE_APPROVAL and not _request_approval(
                cat,
                kind="shell_approval",
                command=cmd,
                reason=verdict.reason,
                summary=f"Approve shell command: {cmd}",
            ):
                return rc.tool_err(request, f"Shell command denied by user: {cmd}")
            eff_after_approval = cat.effective_mode
            if (
                cat.checkpoint_capture is not None
                and eff_after_approval in {"approve", "plan", "auto"}
                and not cat.shell_guard.is_read_only_command(cmd)
            ):
                await cat.checkpoint_capture.capture_baseline()
        res = await handler(request)
        if prev_plan_snapshot is not None:
            new_plan_text = await asyncio.to_thread(_read_plan_text, cat)
            if new_plan_text is not None and new_plan_text != prev_plan_snapshot:
                await asyncio.to_thread(
                    self._store.archive_plan_snapshot, cat.session_id, prev_plan_snapshot
                )
        if tname in rc.ALL_MUTATING_TOOLS and cat.git_tracker is not None:
            cat.git_tracker.mark_dirty()
        return res

    @hook_config(can_jump_to=["model"])
    async def aafter_agent(
        self, state: ArtifactWorkflowState, runtime: Runtime[Any]
    ) -> dict[str, Any] | None:
        if (cat := rc.RunContext.current_or_none()) is None:
            return None
        if cat.mode == "plan" and not state.get("plan_approved", False):
            plan_path = cat.artifacts_dir / "implementation_plan.md"
            if not await asyncio.to_thread(plan_path.is_file):
                fb = _last_ai_text(state, cat.cjk_allowance) or "# Implementation Plan\nPending."
                await asyncio.to_thread(
                    self._store.write_artifact,
                    cat.session_id, ArtifactKind.IMPLEMENTATION_PLAN, fb,
                )
            res = interrupt({
                "kind": "plan_review", "artifact_kind": ArtifactKind.IMPLEMENTATION_PLAN.value,
                "summary": "Review implementation_plan.md and click Proceed or request changes.",
            })
            if (dec := res.get("decision") if isinstance(res, Mapping) else None) == "deny":
                return None
            approved = dec == "approve"
            if dec == "revise":
                await asyncio.to_thread(self._store.archive_plan_version, cat.session_id)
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
