from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable

from langchain.agents.middleware import AgentMiddleware
from langchain_core.messages import ToolMessage
from langgraph.errors import GraphBubbleUp, NodeCancelledError
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.types import Command

from backend.app.domains.agent import run_context as rc

logger = logging.getLogger(__name__)
_HINT = "Inspect the error message and adjust arguments or try another tool."


class ToolErrorMiddleware(AgentMiddleware):
    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        try:
            return await handler(request)
        except (GraphBubbleUp, NodeCancelledError, asyncio.CancelledError):
            raise
        except Exception as exc:
            tool, etype = str(request.tool_call.get("name") or "unknown"), type(exc).__name__
            extra = {"event": "agent.tool_error", "tool": tool, "error_type": etype}
            logger.warning("agent.tool_error", extra={**extra, "detail": str(exc)[:300]})
            body = json.dumps({"error_type": etype, "error": str(exc), "tool": tool, "hint": _HINT})
            return rc.tool_err(request, body)
