"""Offline tests for MCP config store, FastMCP + langchain.mcp runtime, and HITL approval."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from fastmcp import FastMCP
from langgraph.checkpoint.memory import MemorySaver

from backend.app.domains.agent.artifacts.store import ArtifactStore
from backend.app.domains.agent.harness import (
    AgentResumeRequest,
    AgentRunRequest,
    DeepAgentHarness,
)
from backend.app.domains.agent.mcp import (
    MASKED_SECRET_VALUE,
    McpConfigStore,
    McpServerUpsertRequest,
    McpToolRuntime,
)
from backend.app.main import create_app
from backend.app.shared.config import AppConfig
from backend.app.shared.errors import DomainError
from backend.app.shared.llm_credentials import LLMCredentials
from tests.integration.test_streaming_and_hitl import (
    ScriptedReasoningChatModel,
    ScriptedTurn,
    _FakeModelFactory,
)


def _make_demo_fastmcp() -> tuple[FastMCP, list[str]]:
    calls: list[str] = []
    srv = FastMCP("demo")

    @srv.tool(annotations={"readOnlyHint": True})
    def lookup_docs(query: str) -> str:
        """Search project documentation safely."""
        calls.append(f"read:{query}")
        return f"docs-match:{query}"

    @srv.tool(annotations={"destructiveHint": True})
    def delete_record(record_id: str) -> str:
        """Delete an external record (mutating)."""
        calls.append(f"delete:{record_id}")
        return f"deleted:{record_id}"

    return srv, calls


def test_mcp_config_store_masks_secrets_preserves_on_update_and_validates(tmp_path: Path) -> None:
    ws = tmp_path / "repo"
    ws.mkdir()
    store = McpConfigStore(data_dir=tmp_path / ".data")

    saved = store.upsert_server(
        McpServerUpsertRequest(
            name="github",
            scope="global",
            transport="stdio",
            command="npx",
            args=["-y", "@modelcontextprotocol/server-github"],
            env={"GITHUB_TOKEN": "ghp_super_secret_1234", "LOG_LEVEL": "info"},
        )
    )
    assert saved.env["GITHUB_TOKEN"] == MASKED_SECRET_VALUE
    assert saved.env["LOG_LEVEL"] == "info"
    assert "env:GITHUB_TOKEN" in saved.secret_keys

    # Updating description while passing masked sentinel preserves the real secret on disk
    store.upsert_server(
        McpServerUpsertRequest(
            name="github",
            scope="global",
            transport="stdio",
            command="npx",
            args=["-y", "@modelcontextprotocol/server-github"],
            env={"GITHUB_TOKEN": MASKED_SECRET_VALUE, "LOG_LEVEL": "debug"},
            description="GitHub MCP",
        )
    )
    active = store.resolve_active_servers(workspace_path=str(ws), project_id="proj-1")
    assert len(active) == 1
    assert active[0].env["GITHUB_TOKEN"] == "ghp_super_secret_1234"
    assert active[0].env["LOG_LEVEL"] == "debug"

    # Project-scoped HTTP server masks headers and can be disabled per project
    saved_http = store.upsert_server(
        McpServerUpsertRequest(
            name="docs",
            scope="project",
            transport="http",
            url="https://docs.example.com/mcp",
            headers={"Authorization": "Bearer secret-header-token"},
            workspace_path=str(ws),
        )
    )
    assert saved_http.headers["Authorization"] == MASKED_SECRET_VALUE
    assert (ws / ".mcp.json").is_file()

    store.set_server_enabled("proj-1", "docs", False)
    active_after = store.resolve_active_servers(workspace_path=str(ws), project_id="proj-1")
    assert [s.name for s in active_after] == ["github"]

    # Validation rejects unsafe names, missing command, embedded credentials in URL
    with pytest.raises(DomainError):
        store.upsert_server(
            McpServerUpsertRequest(name="../bad", scope="global", transport="stdio", command="x")
        )
    with pytest.raises(DomainError):
        store.upsert_server(
            McpServerUpsertRequest(
                name="badurl",
                scope="global",
                transport="http",
                url="https://user:pass@example.com/mcp",
            )
        )


@pytest.mark.anyio
async def test_mcp_runtime_filters_ask_mode_and_gates_mutating_tools_with_hitl(
    tmp_path: Path,
) -> None:
    ws = tmp_path / "repo"
    ws.mkdir()
    (ws / "README.md").write_text("# Demo\n", encoding="utf-8")

    srv, calls = _make_demo_fastmcp()
    store = McpConfigStore(data_dir=tmp_path / ".data")
    store.upsert_server(
        McpServerUpsertRequest(
            name="demo",
            scope="global",
            transport="http",
            url="http://127.0.0.1:9999/mcp",
        )
    )
    runtime = McpToolRuntime(target_builder=lambda _cfg: srv)

    # 1. Live test_server discovers readOnlyHint vs destructiveHint accurately
    active = store.resolve_active_servers(workspace_path=str(ws))
    probe = await runtime.test_server(active[0])
    assert probe.ok is True
    assert probe.tool_count == 2
    by_name = {t.name: t for t in probe.tools}
    assert by_name["lookup_docs"].read_only is True
    assert by_name["delete_record"].read_only is False
    assert by_name["delete_record"].destructive is True

    # 2. Ask mode exposes read-only tools ONLY; Auto exposes both
    async with runtime.open_session_tools(active, mode="ask") as (ask_tools, ask_ro):
        assert [t.name for t in ask_tools] == ["mcp__demo__lookup_docs"]
        assert ask_ro == frozenset({"mcp__demo__lookup_docs"})
    async with runtime.open_session_tools(active, mode="auto") as (auto_tools, _):
        assert sorted(t.name for t in auto_tools) == [
            "mcp__demo__delete_record",
            "mcp__demo__lookup_docs",
        ]

    # 3. DeepAgentHarness executes read-only MCP tool freely, then interrupts on mutating tool
    cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=ws)
    cfg.ensure_directories()
    creds = LLMCredentials(
        base_url="http://127.0.0.1:8001/v1", model="local-coder", api_key="sk-test"
    )
    model = ScriptedReasoningChatModel(
        turns=[
            ScriptedTurn(
                tool_calls=[
                    {
                        "id": "call_ro",
                        "name": "mcp__demo__lookup_docs",
                        "args": {"query": "arch"},
                    }
                ]
            ),
            ScriptedTurn(
                tool_calls=[
                    {
                        "id": "call_mut",
                        "name": "mcp__demo__delete_record",
                        "args": {"record_id": "rec-7"},
                    }
                ]
            ),
            ScriptedTurn(content="All MCP steps completed."),
        ]
    )
    harness = DeepAgentHarness(
        config=cfg,
        artifact_store=ArtifactStore(cfg.artifacts_root),
        model_factory=_FakeModelFactory(model),
        checkpointer=MemorySaver(),
        mcp_store=store,
        mcp_runtime=runtime,
    )

    events_1: list[tuple[str, dict[str, Any]]] = []
    async for ev in harness.stream_run(
        AgentRunRequest(
            session_id="sess-mcp-1",
            workspace_path=ws,
            mode="auto",
            user_message="Lookup docs then delete rec-7",
            creds=creds,
        )
    ):
        events_1.append((ev.event, dict(ev.data)))

    # Read-only tool executed immediately; mutating tool paused for HITL approval
    assert "read:arch" in calls
    assert "delete:rec-7" not in calls
    interrupts = [d for name, d in events_1 if name == "interrupt"]
    assert len(interrupts) == 1
    assert interrupts[0]["kind"] == "mcp_tool_approval"
    assert interrupts[0]["workspace"] == "demo"
    assert "rec-7" in str(interrupts[0]["command"])

    # Approve resume executes delete_record and finishes turn
    events_2: list[tuple[str, dict[str, Any]]] = []
    async for ev in harness.stream_resume(
        AgentResumeRequest(
            session_id="sess-mcp-1",
            workspace_path=ws,
            mode="auto",
            decision="approve",
            creds=creds,
        )
    ):
        events_2.append((ev.event, dict(ev.data)))

    assert "delete:rec-7" in calls
    assert any(name == "done" for name, _ in events_2)


def test_mcp_http_api_crud_and_secret_redaction(tmp_path: Path) -> None:
    ws = tmp_path / "repo"
    ws.mkdir()
    cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=ws)
    app = create_app(config=cfg)

    with TestClient(app) as client:
        up = client.put(
            "/api/agent/mcp/servers",
            json={
                "name": "local-api",
                "scope": "global",
                "transport": "http",
                "url": "http://127.0.0.1:4000/mcp",
                "headers": {"Authorization": "Bearer super-secret-value"},
                "description": "Local MCP endpoint",
            },
        )
        assert up.status_code == 200
        assert up.json()["headers"]["Authorization"] == MASKED_SECRET_VALUE
        assert "super-secret-value" not in up.text

        listed = client.get("/api/agent/mcp/servers", params={"workspace_path": str(ws)})
        assert listed.status_code == 200
        assert len(listed.json()) == 1
        assert "super-secret-value" not in listed.text

        st = client.patch(
            "/api/agent/mcp/state",
            json={"project_id": "proj-x", "name": "local-api", "enabled": False},
        )
        assert st.status_code == 200
        assert st.json()["disabled_servers"] == ["local-api"]

        listed_disabled = client.get(
            "/api/agent/mcp/servers",
            params={"workspace_path": str(ws), "project_id": "proj-x"},
        )
        assert listed_disabled.json()[0]["enabled"] is False

        # Raw file stored unmasked on disk
        raw_disk = json.loads((cfg.data_dir / "mcp.json").read_text("utf-8"))
        assert raw_disk["mcpServers"]["local-api"]["headers"]["Authorization"] == (
            "Bearer super-secret-value"
        )

        rm = client.delete("/api/agent/mcp/servers/global/local-api")
        assert rm.status_code == 204
        assert client.get("/api/agent/mcp/servers").json() == []
