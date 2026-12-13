"""Runtime adapter bridging configured MCP servers into LangChain tools via langchain.mcp."""

from __future__ import annotations

import asyncio
import logging
import warnings
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from contextlib import AsyncExitStack, asynccontextmanager
from typing import Any

from langchain_core.tools import BaseTool

from backend.app.domains.agent.mcp import entities as e
from backend.app.shared.logging import redact_text

logger = logging.getLogger(__name__)


def _build_mcp_config_dict(cfg: e.McpServerConfig) -> dict[str, Any]:
    if cfg.transport == "stdio":
        entry: dict[str, Any] = {
            "command": cfg.command or "",
            "args": list(cfg.args),
            "transport": "stdio",
        }
        if cfg.env:
            entry["env"] = dict(cfg.env)
        if cfg.cwd:
            entry["cwd"] = cfg.cwd
    else:
        entry = {
            "url": cfg.url or "",
            "transport": cfg.transport,
        }
        if cfg.headers:
            entry["headers"] = dict(cfg.headers)
    return {"mcpServers": {cfg.name: entry}}


def _extract_annotations(tool: BaseTool) -> tuple[bool, bool]:
    meta = tool.metadata if isinstance(tool.metadata, Mapping) else {}
    mcp_ns = meta.get("mcp") if isinstance(meta.get("mcp"), Mapping) else {}
    tool_ns = mcp_ns.get("tool") if isinstance(mcp_ns.get("tool"), Mapping) else {}
    ann = tool_ns.get("annotations") if isinstance(tool_ns.get("annotations"), Mapping) else {}
    read_only = bool(ann.get("read_only_hint") is True or ann.get("readOnlyHint") is True)
    destructive = bool(
        ann.get("destructive_hint") is True or ann.get("destructiveHint") is True
    )
    return read_only, destructive


def _namespace_tool(server_name: str, tool: BaseTool) -> tuple[BaseTool, e.McpToolInfo]:
    read_only, destructive = _extract_annotations(tool)
    raw_name = tool.name
    qualified = f"mcp__{server_name}__{raw_name}"
    merged_meta = {
        **(dict(tool.metadata) if isinstance(tool.metadata, Mapping) else {}),
        "mcp_server_name": server_name,
        "mcp_tool_name": raw_name,
        "mcp_read_only": read_only,
        "mcp_destructive": destructive,
    }
    wrapped = tool.model_copy(update={"name": qualified, "metadata": merged_meta})
    info = e.McpToolInfo(
        name=raw_name,
        qualified_name=qualified,
        description=tool.description or "",
        read_only=read_only,
        destructive=destructive,
    )
    return wrapped, info


def _collect_server_secrets(cfg: e.McpServerConfig) -> tuple[str, ...]:
    vals = [*cfg.env.values(), *cfg.headers.values()]
    return tuple(v for v in vals if isinstance(v, str) and len(v) >= 4)


def _create_mcp_adapter(target: Any) -> Any:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        from langchain.mcp import MCPAdapter

    return MCPAdapter(target)


class McpToolRuntime:
    """Connect MCP servers via FastMCP + langchain.mcp.MCPAdapter with mode filtering."""

    def __init__(
        self,
        *,
        target_builder: Callable[[e.McpServerConfig], Any] | None = None,
    ) -> None:
        self._target_builder = target_builder or _build_mcp_config_dict

    async def test_server(
        self, cfg: e.McpServerConfig, *, timeout_s: float = 15.0
    ) -> e.McpTestResult:
        """Connect to one MCP server, discover tools, and report annotations safely."""
        secrets = _collect_server_secrets(cfg)
        try:
            target = self._target_builder(cfg)
            adapter = _create_mcp_adapter(target)

            async def _probe() -> list[e.McpToolInfo]:
                async with adapter:
                    lc_tools = await adapter.list_tools()
                    return [_namespace_tool(cfg.name, t)[1] for t in lc_tools]

            infos = await asyncio.wait_for(_probe(), timeout=timeout_s)
            return e.McpTestResult(
                ok=True,
                server_name=cfg.name,
                tool_count=len(infos),
                tools=infos,
            )
        except Exception as exc:
            err_msg = redact_text(f"{type(exc).__name__}: {exc}", extra_secrets=secrets)
            logger.warning(
                "mcp.test_failed",
                extra={"event": "mcp.test_failed", "server": cfg.name, "error": err_msg},
            )
            return e.McpTestResult(
                ok=False,
                server_name=cfg.name,
                tool_count=0,
                tools=[],
                error=err_msg,
            )

    @asynccontextmanager
    async def open_session_tools(
        self,
        servers: Sequence[e.McpServerConfig],
        *,
        mode: str,
        timeout_s: float = 12.0,
    ) -> AsyncIterator[tuple[list[BaseTool], frozenset[str]]]:
        """Keep active MCP server sessions open for a turn and yield filtered LangChain tools."""
        if not servers:
            yield [], frozenset()
            return

        is_ask = mode == "ask"
        tools: list[BaseTool] = []
        read_only_names: set[str] = set()

        async with AsyncExitStack() as stack:
            async def _connect_one(
                cfg: e.McpServerConfig,
            ) -> tuple[list[BaseTool], set[str]] | None:
                secrets = _collect_server_secrets(cfg)
                sub_stack = AsyncExitStack()
                try:
                    target = self._target_builder(cfg)
                    adapter = _create_mcp_adapter(target)
                    await asyncio.wait_for(
                        sub_stack.enter_async_context(adapter), timeout=timeout_s
                    )
                    raw_tools = await asyncio.wait_for(adapter.list_tools(), timeout=timeout_s)
                    srv_tools: list[BaseTool] = []
                    srv_ro: set[str] = set()
                    for raw_tool in raw_tools:
                        wrapped, info = _namespace_tool(cfg.name, raw_tool)
                        if is_ask and not info.read_only:
                            continue
                        if info.read_only:
                            srv_ro.add(info.qualified_name)
                        srv_tools.append(wrapped)
                    stack.push_async_exit(sub_stack.pop_all())
                    return srv_tools, srv_ro
                except BaseException as exc:
                    try:
                        await sub_stack.aclose()
                    except Exception:
                        logger.debug("mcp.failed_adapter_close_error", exc_info=True)
                    if not isinstance(exc, Exception):
                        raise
                    err_msg = redact_text(f"{type(exc).__name__}: {exc}", extra_secrets=secrets)
                    logger.warning(
                        "mcp.connect_skipped",
                        extra={
                            "event": "mcp.connect_skipped",
                            "server": cfg.name,
                            "error": err_msg,
                        },
                    )
                    return None

            results = await asyncio.gather(*(_connect_one(cfg) for cfg in servers))
            for item in results:
                if item is None:
                    continue
                srv_tools, srv_ro = item
                tools.extend(srv_tools)
                read_only_names.update(srv_ro)
            yield tools, frozenset(read_only_names)
