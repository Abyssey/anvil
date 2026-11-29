"""Lazy subdirectory AGENTS.md context injector with strict symlink confinement."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Mapping
from pathlib import Path

from langchain.agents.middleware import AgentMiddleware
from langchain.agents.middleware.types import ToolCallRequest
from langchain_core.messages import ToolMessage
from langgraph.types import Command

from backend.app.domains.agent.run_context import RunContext

_MAX_INJECTED_BYTES = 16 * 1024


def _read_confined_ancestor_agents(
    workspace: Path,
    candidates: list[Path],
    *,
    root_already_loaded: bool,
    root_agents_file: Path,
    seen: set[str],
) -> list[str]:
    additions: list[str] = []
    total_bytes = 0
    for agents_file in candidates:
        if agents_file.is_symlink():
            continue
        try:
            resolved_agents = agents_file.resolve()
            rel_agents = resolved_agents.relative_to(workspace).as_posix()
        except (OSError, ValueError):
            continue
        if root_already_loaded and resolved_agents == root_agents_file:
            continue
        key = str(resolved_agents)
        if key in seen or not resolved_agents.is_file():
            continue
        try:
            st = resolved_agents.stat()
            if st.st_size > _MAX_INJECTED_BYTES or total_bytes + st.st_size > _MAX_INJECTED_BYTES:
                continue
            raw_bytes = resolved_agents.read_bytes()
        except OSError:
            continue
        seen.add(key)
        total_bytes += len(raw_bytes)
        text = raw_bytes.decode("utf-8", errors="replace").strip()
        if text:
            additions.append(f'<agents_md path="/{rel_agents}">\n{text}\n</agents_md>')
    return additions


class SubdirAgentsReadMiddleware(AgentMiddleware):
    """Appends ancestor subdirectory AGENTS.md instructions the first time a file is read."""

    def __init__(self, *, skip_root: bool = False, stateless_per_call: bool = False) -> None:
        self._skip_root = skip_root
        self._stateless_per_call = stateless_per_call
        self._loaded_by_session: dict[str, set[str]] = {}

    def clear_session(self, session_id: str) -> None:
        self._loaded_by_session.pop(session_id, None)

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        result = await handler(request)
        if not isinstance(result, ToolMessage) or not isinstance(result.content, str):
            return result

        tc = request.tool_call
        if tc.get("name") != "read_file":
            return result

        catalog = RunContext.current_or_none()
        if catalog is None:
            return result

        args = tc.get("args")
        raw_path = args.get("file_path") if isinstance(args, Mapping) else None
        if not isinstance(raw_path, str):
            return result
        clean_virtual = raw_path.strip().lstrip("/")
        if clean_virtual.startswith(("artifacts/", "skills/", "memories/")):
            return result

        workspace = catalog.workspace_path.resolve()
        try:
            target = (workspace / clean_virtual).resolve()
            rel = target.relative_to(workspace)
        except (OSError, ValueError):
            return result

        memory_contents = (
            request.state.get("memory_contents")
            if isinstance(request.state, Mapping)
            else None
        )
        root_already_loaded = self._skip_root or (
            isinstance(memory_contents, Mapping) and "/AGENTS.md" in memory_contents
        )
        root_agents_file = workspace / "AGENTS.md"

        seen: set[str] = (
            set()
            if self._stateless_per_call
            else self._loaded_by_session.setdefault(catalog.session_id, set())
        )
        candidates = self._ancestor_agents_files(workspace, workspace / rel.parent)
        additions = await asyncio.to_thread(
            _read_confined_ancestor_agents,
            workspace,
            candidates,
            root_already_loaded=root_already_loaded,
            root_agents_file=root_agents_file,
            seen=seen,
        )
        if not additions:
            return result

        suffix = "\n\n" + "\n\n".join(additions)
        updated_content = f"{result.content}{suffix}"
        return result.model_copy(update={"content": updated_content})

    @staticmethod
    def _ancestor_agents_files(workspace: Path, start_dir: Path) -> list[Path]:
        chain: list[Path] = []
        current = start_dir.resolve()
        while True:
            if not current.is_symlink():
                chain.append(current / "AGENTS.md")
            if current == workspace or current.parent == current:
                break
            current = current.parent
        chain.reverse()
        return chain
