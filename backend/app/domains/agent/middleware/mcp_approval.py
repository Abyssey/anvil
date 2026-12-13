"""HITL approval middleware for mutating / non-read-only external MCP tools."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable, Mapping
from typing import Any

from langchain.agents.middleware import AgentMiddleware
from langchain_core.messages import ToolMessage
from langgraph.errors import GraphBubbleUp, NodeCancelledError
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.types import Command, interrupt

from backend.app.domains.agent import run_context as rc


def _parse_mcp_qualified_name(name: str) -> tuple[str, str]:
    parts = name.split("__", 2)
    if len(parts) == 3 and parts[0] == "mcp":
        return parts[1], parts[2]
    return "mcp", name


class McpApprovalMiddleware(AgentMiddleware):
    """Gate non-readOnlyHint MCP tools behind explicit LangGraph HITL interrupt()."""

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command[Any]]],
    ) -> ToolMessage | Command[Any]:
        tname = str(request.tool_call.get("name") or "")
        if not tname.startswith("mcp__"):
            return await handler(request)

        cat = rc.RunContext.current_or_none()
        tool_obj = getattr(request, "tool", None)
        tool_meta = getattr(tool_obj, "metadata", None)
        is_ro = (
            (isinstance(tool_meta, Mapping) and tool_meta.get("mcp_read_only") is True)
            or (cat is not None and tname in cat.mcp_read_only_tools)
        )
        if is_ro:
            return await handler(request)

        if cat is not None and cat.mode == "ask":
            return rc.tool_err(
                request,
                f"Read-only Ask mode blocks non-read-only MCP tool '{tname}'.",
            )

        server_name, raw_tool = _parse_mcp_qualified_name(tname)
        args = request.tool_call.get("args") or {}
        try:
            args_preview = json.dumps(args, ensure_ascii=False, indent=2)
        except TypeError:
            args_preview = str(args)

        resume = interrupt(
            {
                "kind": "mcp_tool_approval",
                "summary": f"MCP tool approval: {server_name} / {raw_tool}",
                "command": args_preview,
                "workspace": server_name,
                "reason": (
                    f"External MCP tool '{raw_tool}' on server '{server_name}' is not marked "
                    "readOnlyHint=true and requires approval before running."
                ),
            }
        )
        decision = (
            str(resume.get("decision") or "").strip().lower()
            if isinstance(resume, Mapping)
            else str(resume or "").strip().lower()
        )
        if decision == "approve_session":
            if cat is not None:
                cat.session_auto_approved[0] = True
        elif decision != "approve":
            return rc.tool_err(request, f"User denied MCP tool '{raw_tool}' on '{server_name}'.")

        try:
            return await handler(request)
        except (GraphBubbleUp, NodeCancelledError, asyncio.CancelledError):
            raise
