from __future__ import annotations

from collections.abc import Awaitable, Callable

from langchain.agents.middleware import AgentMiddleware
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.messages import AIMessage, SystemMessage, ToolMessage
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.types import Command

from backend.app.domains.agent import run_context as rc

_SUB_BUDGET_NOTE = (
    "\n\n## Subagent Step Budget Reached\n- Summarize all findings gathered so far in Korean "
    "(한국어) without calling any further tools."
)


def _tname(t: object) -> str:
    if not isinstance(t, dict):
        return str(getattr(t, "name", ""))
    fn = t.get("function")
    return (
        fn["name"]
        if isinstance(fn, dict) and isinstance(fn.get("name"), str)
        else str(t.get("name") or "")
    )


class ReadOnlyToolGuardMiddleware(AgentMiddleware):
    def __init__(self, *, max_calls: int = 60) -> None:
        self._max_calls = max_calls

    async def awrap_model_call(
        self, request: ModelRequest, handler: Callable[[ModelRequest], Awaitable[ModelResponse]]
    ) -> ModelResponse:
        cat = rc.RunContext.current_or_none()
        cap = min(self._max_calls, max(3, cat.soft_step_limit // 2)) if cat else self._max_calls
        if sum(1 for m in request.messages if isinstance(m, AIMessage)) >= cap:
            base = request.system_message.content if request.system_message else ""
            sys_txt = f"{base}{_SUB_BUDGET_NOTE}" if isinstance(base, str) else _SUB_BUDGET_NOTE
            return await handler(
                request.override(tools=[], system_message=SystemMessage(content=sys_txt.strip()))
            )
        tools = [t for t in request.tools if _tname(t) not in rc.ALL_MUTATING_TOOLS]
        return await handler(request.override(tools=tools))

    async def awrap_tool_call(
        self, request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        if (name := str(request.tool_call.get("name") or "")) in rc.ALL_MUTATING_TOOLS:
            return rc.tool_err(request, f"Error: Tool '{name}' is disabled in read-only subagent.")
        return await handler(request)
