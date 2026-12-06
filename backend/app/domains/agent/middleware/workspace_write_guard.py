"""Tool middleware enforcing lazy per-workspace write leases and strict read-before-edit."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

from langchain.agents.middleware import AgentMiddleware
from langchain_core.messages import ToolMessage
from langgraph.errors import GraphBubbleUp, NodeCancelledError
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.types import Command

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.sandbox.shell_guard import ShellGuard
from backend.app.shared import fs
from backend.app.shared.errors import PathEscapeError


def _resolve_workspace_target(workspace_path: Path, raw_path: object) -> Path | None:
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


async def _acquire_lease_or_err(
    request: ToolCallRequest, cat: rc.RunCatalog
) -> ToolMessage | None:
    if cat.lease_registry is None:
        return None
    blocker = await cat.lease_registry.acquire(
        cat.workspace_path, cat.session_id, timeout_s=cat.lease_wait_s
    )
    if blocker is None:
        return None
    cat.notices.append({
        "kind": "workspace_busy",
        "blocking_session_id": blocker,
        "workspace_path": str(cat.workspace_path),
    })
    return rc.tool_err(
        request,
        f"다른 세션({blocker})이 워크스페이스('{cat.workspace_path.name}')를 수정 중이어서 "
        f"{cat.lease_wait_s:g}초 대기 후에도 쓰기 리스를 얻지 못했습니다. "
        "읽기/분석 작업을 진행하거나 상대 세션 완료 후 다시 시도하세요.",
    )


class WorkspaceWriteGuardMiddleware(AgentMiddleware):
    """Acquire lazy workspace write leases and enforce strict read-before-edit checks."""

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command[Any]]],
    ) -> ToolMessage | Command[Any]:
        if (cat := rc.RunContext.current_or_none()) is None:
            return await handler(request)
        if cat.read_tracker is None and cat.lease_registry is None:
            return await handler(request)

        tname = str(request.tool_call.get("name") or "")
        args = request.tool_call.get("args") or {}

        if tname == "read_file":
            real = _resolve_workspace_target(cat.workspace_path, args.get("file_path"))
            try:
                res = await handler(request)
            except (GraphBubbleUp, NodeCancelledError, asyncio.CancelledError):
                raise
            if real is not None and cat.read_tracker is not None and not rc.is_tool_error(res):
                await asyncio.to_thread(cat.read_tracker.record, real)
            return res

        if tname in rc.WS_MUTATING_TOOLS:
            raw_fp = args.get("file_path")
            if isinstance(raw_fp, str) and fs.is_non_workspace_virtual_path(raw_fp):
                return await handler(request)
            if (lease_err := await _acquire_lease_or_err(request, cat)) is not None:
                return lease_err
            real = _resolve_workspace_target(cat.workspace_path, raw_fp)
            if (
                real is not None
                and cat.read_tracker is not None
                and (stale_err := await asyncio.to_thread(cat.read_tracker.check_writable, real))
            ):
                return rc.tool_err(request, stale_err)
            try:
                res = await handler(request)
            except (GraphBubbleUp, NodeCancelledError, asyncio.CancelledError):
                raise
            if real is not None and cat.read_tracker is not None and not rc.is_tool_error(res):
                if tname == "delete":
                    await asyncio.to_thread(cat.read_tracker.forget, real)
                else:
                    await asyncio.to_thread(cat.read_tracker.record, real)
            return res

        if tname == "execute":
            cmd = str(args.get("command") or "")
            if (
                not ShellGuard.is_read_only_command(cmd)
                and (lease_err := await _acquire_lease_or_err(request, cat)) is not None
            ):
                return lease_err
            return await handler(request)

        return await handler(request)
