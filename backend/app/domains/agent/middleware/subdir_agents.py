from __future__ import annotations

import asyncio
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Mapping
from contextlib import suppress
from pathlib import Path

from langchain.agents.middleware import AgentMiddleware
from langchain.agents.middleware.types import ToolCallRequest
from langchain_core.messages import ToolMessage
from langgraph.types import Command

from backend.app.domains.agent import run_context as rc
from backend.app.shared import fs
from backend.app.shared.errors import PathEscapeError

_MAX_BYTES = 16 * 1024


def _read_ancestors(
    ws: Path, start: Path, *, skip_root: bool, seen: set[str]
) -> tuple[list[str], list[str]]:
    chain, cur = [], start.resolve()
    while True:
        if not cur.is_symlink():
            chain.append(cur / "AGENTS.md")
        if cur == ws or cur.parent == cur:
            break
        cur = cur.parent
    root_agents, additions, newly_seen, total = ws / "AGENTS.md", [], [], 0
    seen_local = set(seen)
    for cand in reversed(chain):
        if not cand.is_symlink():
            with suppress(OSError, ValueError):
                res = cand.resolve()
                rel = res.relative_to(ws).as_posix()
                if (
                    res.is_file() and not (skip_root and res == root_agents)
                    and str(res) not in seen_local
                    and (sz := res.stat().st_size) <= _MAX_BYTES and total + sz <= _MAX_BYTES
                ):
                    raw = res.read_bytes()
                    seen_local.add(str(res))
                    newly_seen.append(str(res))
                    total += len(raw)
                    if txt := raw.decode("utf-8", errors="replace").strip():
                        additions.append(f'<agents_md path="/{rel}">\n{txt}\n</agents_md>')
    return additions, newly_seen


class SubdirAgentsReadMiddleware(AgentMiddleware):
    def __init__(
        self,
        *,
        skip_root: bool = False,
        stateless_per_call: bool = False,
        max_sessions: int = 64,
    ) -> None:
        self._skip_root, self._stateless = skip_root, stateless_per_call
        self._max_sessions = max(1, max_sessions)
        self._loaded_by_session: OrderedDict[str, set[str]] = OrderedDict()

    def clear_session(self, session_id: str) -> None:
        self._loaded_by_session.pop(session_id, None)

    def _session_loaded_set(self, session_id: str) -> set[str]:
        if session_id in self._loaded_by_session:
            self._loaded_by_session.move_to_end(session_id)
            return self._loaded_by_session[session_id]
        entry: set[str] = set()
        self._loaded_by_session[session_id] = entry
        while len(self._loaded_by_session) > self._max_sessions:
            self._loaded_by_session.popitem(last=False)
        return entry

    async def awrap_tool_call(
        self, request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        res = await handler(request)
        cat = rc.RunContext.current_or_none()
        args = request.tool_call.get("args")
        raw_p = args.get("file_path") if isinstance(args, Mapping) else None
        if (
            cat is None or not isinstance(res, ToolMessage) or not isinstance(res.content, str)
            or request.tool_call.get("name") != "read_file"
            or not isinstance(raw_p, str) or fs.is_non_workspace_virtual_path(raw_p)
        ):
            return res
        ws = cat.workspace_path.resolve()
        try:
            start = ws / fs.resolve_confined(ws, raw_p).relative_to(ws).parent
        except PathEscapeError:
            return res
        mem = request.state.get("memory_contents") if isinstance(request.state, Mapping) else None
        skip_r = self._skip_root or (isinstance(mem, Mapping) and "/AGENTS.md" in mem)
        seen = set() if self._stateless else self._session_loaded_set(cat.session_id)
        adds, new_paths = await asyncio.to_thread(
            _read_ancestors, ws, start, skip_root=skip_r, seen=set(seen)
        )
        seen.update(new_paths)
        return (
            res.model_copy(update={"content": "\n\n".join([res.content, *adds])}) if adds else res
        )
