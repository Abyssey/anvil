"""LangGraph SQLite checkpointer opener and LRU compiled DeepAgent graph cache."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from collections import OrderedDict
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import aiosqlite
from deepagents import create_deep_agent
from deepagents.middleware.filesystem import FilesystemPermission
from langchain.agents.middleware import TodoListMiddleware
from langchain_core.tools import BaseTool, StructuredTool
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.artifacts.store import ArtifactStore
from backend.app.domains.agent.ask_user_tool import build_ask_user_tool
from backend.app.domains.agent.middleware import (
    artifact_workflow,
    language_guard,
    loop_guard,
    mcp_approval,
    model_retries,
    run_prompt,
    steering_queue,
    subdir_agents,
    tool_errors,
    ui_quality,
    verification,
    workspace_write_guard,
)
from backend.app.domains.agent.model_adapter import ModelFactory
from backend.app.domains.agent.sandbox.sandbox_mounts import (
    GuardedLocalShellSandbox,
    VirtualWorkspaceRouter,
)
from backend.app.domains.agent.subagents import build_subagents
from backend.app.shared.config import AppConfig, normalize_sqlite_journal_mode
from backend.app.shared.llm_credentials import LLMCredentials

logger = logging.getLogger(__name__)
_ASK_PERMS = [FilesystemPermission(operations=["write"], paths=["/**"], mode="deny")]


@asynccontextmanager
async def open_checkpointer(
    sqlite_path: Path,
    *,
    journal_mode: str = "WAL",
    busy_timeout_ms: int = 15_000,
    lock: asyncio.Lock | None = None,
) -> AsyncIterator[AsyncSqliteSaver]:
    mode = normalize_sqlite_journal_mode(journal_mode)
    async with aiosqlite.connect(sqlite_path, timeout=max(5.0, busy_timeout_ms / 1000.0)) as conn:
        await conn.execute(f"PRAGMA busy_timeout={busy_timeout_ms};")
        await conn.execute("PRAGMA auto_vacuum=INCREMENTAL;")
        saver = AsyncSqliteSaver(conn)
        if lock is not None:
            saver.lock = lock
        await saver.setup()
        await conn.execute(f"PRAGMA busy_timeout={busy_timeout_ms};")
        async with conn.execute(f"PRAGMA journal_mode={mode};") as cur:
            row = await cur.fetchone()
            actual = str(row[0]).upper() if row and row[0] else ""
        if actual != mode:
            raise RuntimeError(
                f"Failed to set LangGraph checkpointer journal_mode='{mode}' "
                f"(effective='{actual}') at '{sqlite_path}'."
            )
        await conn.execute(f"PRAGMA synchronous={'FULL' if mode == 'DELETE' else 'NORMAL'};")
        await conn.commit()
        yield saver


def _tool_schema_json(tool: BaseTool) -> str:
    schema = getattr(tool, "args_schema", None)
    if schema is None:
        return ""
    if isinstance(schema, dict):
        return json.dumps(schema, sort_keys=True, default=str)
    if hasattr(schema, "model_json_schema"):
        return json.dumps(schema.model_json_schema(), sort_keys=True, default=str)
    return repr(schema)


def _tools_signature(extra_tools: Sequence[BaseTool]) -> str:
    if not extra_tools:
        return ""
    h = hashlib.sha256()
    for tool in sorted(extra_tools, key=lambda t: t.name):
        h.update(tool.name.encode("utf-8"))
        h.update(b"\0")
        h.update((tool.description or "").encode("utf-8"))
        h.update(b"\0")
        h.update(_tool_schema_json(tool).encode("utf-8"))
        h.update(b"\n")
    return h.hexdigest()[:16]


def _build_mcp_proxy_tool(tool: BaseTool) -> BaseTool:
    """Wrap an ephemeral MCP tool so cached graphs dispatch through the active RunCatalog."""
    qualified_name = tool.name

    async def _invoke_active(**kwargs: Any) -> Any:
        cat = rc.RunContext.current()
        live = cat.mcp_tool_map.get(qualified_name)
        if live is None:
            raise RuntimeError(f"MCP tool '{qualified_name}' is not active in the current run.")
        return await live.ainvoke(kwargs)

    return StructuredTool(
        name=qualified_name,
        description=tool.description or "",
        args_schema=tool.args_schema,
        metadata=dict(tool.metadata) if isinstance(tool.metadata, dict) else None,
        response_format=getattr(tool, "response_format", "content"),
        coroutine=_invoke_active,
    )


class AgentGraphCache:
    """Compile and LRU-cache DeepAgents graphs keyed by credential fingerprint, mode, and tools."""

    def __init__(
        self,
        *,
        config: AppConfig,
        artifact_store: ArtifactStore,
        model_factory: ModelFactory,
        checkpointer: BaseCheckpointSaver[Any] | None,
        global_skills_dir: Path,
        subdir_middleware: subdir_agents.SubdirAgentsReadMiddleware,
        max_cached_graphs: int = 8,
    ) -> None:
        self._config = config
        self._artifact_store = artifact_store
        self._model_factory = model_factory
        self._checkpointer = checkpointer
        self._global_skills_dir = global_skills_dir
        self._subdir_mw = subdir_middleware
        self._max_cached_graphs = max_cached_graphs
        self._graphs: OrderedDict[tuple[str, str, str], Any] = OrderedDict()

    def get_or_build(
        self,
        creds: LLMCredentials,
        mode: str,
        *,
        extra_tools: Sequence[BaseTool] = (),
    ) -> Any:
        tools_sig = _tools_signature(extra_tools)
        cache_key = (creds.cache_fingerprint(), mode, tools_sig)
        if (graph := self._graphs.get(cache_key)) is not None:
            self._graphs.move_to_end(cache_key)
            return graph
        model, is_ask = self._model_factory.build(creds), mode == "ask"
        explorer_model = self._model_factory.build(creds, disable_thinking=True)
        b_dir, g_dir = self._config.bundled_skills_dir, self._global_skills_dir
        backend = (
            VirtualWorkspaceRouter(b_dir, global_skills_dir=g_dir, read_only_workspace=True)
            if is_ask else GuardedLocalShellSandbox(b_dir, global_skills_dir=g_dir)
        )
        mem_mw = run_prompt.DynamicMemoryMiddleware(
            backend=backend,
            sources=list(run_prompt.PROJECT_MEMORY_SOURCES),
            add_cache_control=True,
            system_prompt=run_prompt.PROJECT_MEMORY_SYSTEM_PROMPT,
        )
        subagents = build_subagents(
            mode=mode,
            model=model,
            explorer_model=explorer_model,
            explorer_max_calls=self._config.explorer_max_steps,
            reviewer_max_calls=self._config.reviewer_max_steps,
        )
        bound_extra_tools = [_build_mcp_proxy_tool(t) for t in extra_tools]
        graph = create_deep_agent(
            model=model,
            tools=[build_ask_user_tool(), *bound_extra_tools],
            backend=backend,
            permissions=_ASK_PERMS if is_ask else None,
            skills=["/skills/"],
            subagents=subagents,
            checkpointer=self._checkpointer,
            middleware=[
                *(() if is_ask else (TodoListMiddleware(),)),
                steering_queue.SteeringQueueMiddleware(),
                run_prompt.RunPromptMiddleware(mode),
                mem_mw,
                self._subdir_mw,
                language_guard.LanguageGuardMiddleware(),
                loop_guard.LoopGuardMiddleware(scope="root"),
                tool_errors.ToolErrorMiddleware(),
                model_retries.ModelRetryMiddleware(),
                *(() if is_ask else (verification.VerificationLoopMiddleware(),)),
                artifact_workflow.ArtifactWorkflowMiddleware(artifact_store=self._artifact_store),
                workspace_write_guard.WorkspaceWriteGuardMiddleware(),
                *(() if is_ask else (ui_quality.UiQualityMiddleware(),)),
                *(() if not extra_tools else (mcp_approval.McpApprovalMiddleware(),)),
            ],
        )
        self._graphs[cache_key] = graph
        while len(self._graphs) > self._max_cached_graphs:
            self._graphs.popitem(last=False)
        info = {"event": "agent.graph_built", "model": creds.model, "base_url": creds.base_url}
        logger.info(
            "agent.graph_built",
            extra={
                **info,
                "mode": mode,
                "cache_fingerprint": cache_key[0],
                "mcp_tools": len(extra_tools),
            },
        )
        return graph
