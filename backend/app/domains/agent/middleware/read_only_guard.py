from __future__ import annotations

from collections.abc import Awaitable, Callable

from langchain.agents.middleware import AgentMiddleware
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.messages import ToolMessage
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.types import Command

from backend.app.domains.agent import run_context as rc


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
    async def awrap_model_call(
        self, request: ModelRequest, handler: Callable[[ModelRequest], Awaitable[ModelResponse]]
    ) -> ModelResponse:
        tools = [t for t in request.tools if _tname(t) not in rc.ALL_MUTATING_TOOLS]
        return await handler(request.override(tools=tools))

    async def awrap_tool_call(
        self, request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        if (name := str(request.tool_call.get("name") or "")) in rc.ALL_MUTATING_TOOLS:
            return rc.tool_err(request, f"Error: Tool '{name}' is disabled in read-only subagent.")
        return await handler(request)
