"""Agent middleware running Systomic UI quality feedback and turn-end auto-correction."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from langchain.agents.middleware import AgentMiddleware, hook_config
from langchain.agents.middleware.types import AgentState
from langchain_core.messages import HumanMessage, ToolMessage
from langgraph.errors import GraphBubbleUp, NodeCancelledError
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.runtime import Runtime
from langgraph.types import Command

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.sandbox.ui_quality import SystomicRunner, UiQualityMode
from backend.app.shared import fs
from backend.app.shared.errors import PathEscapeError


def _resolve_target(workspace_path: Path, raw_path: object) -> Path | None:
    if not isinstance(raw_path, str) or not raw_path.strip():
        return None
    if fs.is_non_workspace_virtual_path(raw_path):
        return None
    norm = fs.normalize_virtual_path(raw_path)
    if fs.has_dotdot(norm):
        return None
    try:
        return fs.resolve_confined(workspace_path, norm, reject_root=True)
    except PathEscapeError:
        return None


@dataclass
class UiQualityTracker:
    mode: UiQualityMode = "off"
    auto_fix: bool = True
    max_fix_rounds: int = 2
    modified_ui_files: set[Path] = field(default_factory=set)
    fix_rounds: int = 0
    total_auto_fixed: int = 0
    last_error_count: int = 0

    def note_modified(self, path: Path) -> None:
        self.modified_ui_files.add(path.resolve())


class UiQualityMiddleware(AgentMiddleware):
    """Run Systomic after UI file writes and enforce up to N turn-end self-fix passes."""

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command[Any]]],
    ) -> ToolMessage | Command[Any]:
        try:
            res = await handler(request)
        except (GraphBubbleUp, NodeCancelledError, asyncio.CancelledError):
            raise
        if (cat := rc.RunContext.current_or_none()) is None:
            return res
        tracker, runner = cat.ui_quality_tracker, cat.ui_quality_runner
        if tracker is None or runner is None or tracker.mode == "off":
            return res
        tname = str(request.tool_call.get("name") or "")
        if tname not in {"write_file", "edit_file"}:
            return res
        if not isinstance(res, ToolMessage) or rc.is_tool_error(res):
            return res

        args = request.tool_call.get("args") or {}
        real = _resolve_target(cat.workspace_path, args.get("file_path"))
        if real is None or not await asyncio.to_thread(runner.is_ui_target, real):
            return res
        if not await asyncio.to_thread(real.is_file):
            return res

        tracker.note_modified(real)
        lint_res = await runner.lint_files(
            [real],
            workspace_root=cat.workspace_path,
            mode=tracker.mode,
            auto_fix=tracker.auto_fix,
        )
        if lint_res.auto_fixed_files:
            tracker.total_auto_fixed += len(lint_res.auto_fixed_files)
            if cat.read_tracker is not None:
                await asyncio.to_thread(cat.read_tracker.record, real)
            if cat.git_tracker is not None:
                await cat.git_tracker.refresh()

        if lint_res.auto_fixed_files or lint_res.diagnostics:
            feedback = lint_res.format_feedback(
                heading=f"[UI Quality Guard · systomic:{tracker.mode}]",
            )
            txt = res.content if isinstance(res.content, str) else str(res.content)
            return res.model_copy(
                update={"content": f"{txt}\n\n{feedback}", "name": res.name or tname}
            )
        return res

    @hook_config(can_jump_to=["model"])
    async def aafter_agent(
        self, state: AgentState[Any], runtime: Runtime[Any]
    ) -> dict[str, Any] | None:
        if (cat := rc.RunContext.current_or_none()) is None:
            return None
        if cat.mode == "ask":
            return None
        if cat.mode == "plan" and not state.get("plan_approved", False):
            return None
        tracker: UiQualityTracker | None = cat.ui_quality_tracker
        runner: SystomicRunner | None = cat.ui_quality_runner
        if tracker is None or runner is None or tracker.mode == "off":
            return None
        existing = await asyncio.to_thread(
            lambda: sorted(p for p in tracker.modified_ui_files if p.is_file())
        )
        if not existing:
            return None

        lint_res = await runner.lint_files(
            existing,
            workspace_root=cat.workspace_path,
            mode=tracker.mode,
            auto_fix=False,
        )
        tracker.last_error_count = lint_res.error_count
        if lint_res.error_count == 0 or tracker.fix_rounds >= tracker.max_fix_rounds:
            return None

        tracker.fix_rounds += 1
        feedback = lint_res.format_feedback(
            heading=(
                f"[UI Quality Guard · Auto-Fix Round "
                f"{tracker.fix_rounds}/{tracker.max_fix_rounds}] "
                "Resolve these systomic UI errors in the modified files before finishing:"
            ),
        )
        return {"messages": [HumanMessage(feedback)], "jump_to": "model"}
