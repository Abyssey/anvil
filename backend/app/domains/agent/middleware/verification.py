from __future__ import annotations

import logging
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Literal

from langchain.agents.middleware import AgentMiddleware
from langchain.agents.middleware.types import AgentState
from langchain_core.messages import ToolMessage
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.runtime import Runtime
from langgraph.types import Command

from backend.app.domains.agent import run_context as rc
from backend.app.shared import fs

logger = logging.getLogger(__name__)
VerificationStamp = Literal["passed", "failed", "none", "not_needed"]
_EXIT_RE = re.compile(r"(?:exit[_\s-]?code|returncode)(?:\s*[:=]\s*|\s+)(-?\d+)", re.IGNORECASE)
_SKIP_PFX = (
    "Command blocked:",
    "Shell command denied",
    "Plan approval",
    "File modification denied",
    "Modification of governance",
)
_STRIKE_NOTICE = (
    "\n\n[Verification Three-Strike Rule] Automated verification failed 3 consecutive times. "
    "Stop retrying blindly or weakening tests; summarize failure evidence and root cause."
)


def _succeeded(res: ToolMessage) -> bool:
    if rc.is_tool_error(res):
        return False
    art = getattr(res, "artifact", None)
    if isinstance(art, dict) and type(c := art.get("exit_code")) is int:
        return c == 0
    matches = _EXIT_RE.findall(res.content if isinstance(res.content, str) else str(res.content))
    return int(matches[-1]) == 0 if matches else True


@dataclass
class VerificationTracker:
    max_strikes: int = 3
    mutated_workspace: bool = False
    verification_commands: list[str] = field(default_factory=list)
    last_verification_passed: bool | None = None
    consecutive_failures: int = 0

    def record_workspace_mutation(self) -> None:
        self.mutated_workspace = True
        if self.last_verification_passed is True:
            self.last_verification_passed = None

    def record_verification(self, command: str, *, passed: bool) -> bool:
        self.verification_commands.append(command.strip())
        self.last_verification_passed = passed
        self.consecutive_failures = 0 if passed else self.consecutive_failures + 1
        return not passed and self.consecutive_failures >= self.max_strikes

    @property
    def stamp(self) -> VerificationStamp:
        if self.last_verification_passed is not None:
            return "passed" if self.last_verification_passed else "failed"
        return "none" if self.mutated_workspace else "not_needed"


class VerificationLoopMiddleware(AgentMiddleware):
    async def awrap_tool_call(
        self, request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        res = await handler(request)
        if (cat := rc.RunContext.current_or_none()) is None or cat.verification_tracker is None:
            return res
        tr, tname = cat.verification_tracker, str(request.tool_call.get("name") or "")
        args = request.tool_call.get("args") or {}
        is_err = rc.is_tool_error(res)
        if tname in rc.WS_MUTATING_TOOLS:
            fp = str(args.get("file_path") or "")
            if not is_err and not fs.is_non_workspace_virtual_path(fp):
                tr.record_workspace_mutation()
        elif tname == "execute" and isinstance(res, ToolMessage):
            cmd, txt = str(args.get("command") or ""), str(res.content)
            if (
                not (is_err and txt.startswith(_SKIP_PFX))
                and cat.shell_guard.is_verification_command(cmd)
                and tr.record_verification(cmd, passed=_succeeded(res))
            ):
                return res.model_copy(
                    update={"content": f"{txt}{_STRIKE_NOTICE}", "name": res.name or "execute"}
                )
        return res

    async def aafter_agent(
        self, state: AgentState[Any], runtime: Runtime[Any]
    ) -> dict[str, Any] | None:
        if (cat := rc.RunContext.current_or_none()) is None or cat.verification_tracker is None:
            return None
        tr, gt = cat.verification_tracker, cat.git_tracker
        if gt is not None:
            await gt.refresh_if_dirty()
        if (
            not tr.mutated_workspace and gt and gt.has_changes
            and gt.baseline and gt.latest != gt.baseline
        ):
            tr.mutated_workspace = True
        if cat.mode in {"plan", "auto"} and tr.stamp == "none":
            ev = "verification.observe_unverified_mutation"
            info = {"event": ev, "session_id": cat.session_id, "mode": cat.mode}
            logger.info(ev, extra={**info, "verification_stamp": "none"})
        return None
