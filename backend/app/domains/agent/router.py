"""HTTP endpoints for agent configuration, LLM connectivity, prompt inspection, and MCP."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Query, status

from backend.app.domains.agent.mcp import entities as mcp_e
from backend.app.domains.agent.prompt_inspector import PromptPreviewResponse
from backend.app.domains.agent.sandbox import ui_quality as uiq
from backend.app.shared import dependencies as deps

router = APIRouter(prefix="/api/agent", tags=["agent"])
ReqStr = Annotated[str, Query(min_length=1)]
QStr = Annotated[str, Query()]


@router.post("/llm-ping")
async def ping_llm(
    creds: deps.LLMCredentialsDep, model_factory: deps.ModelFactoryDep
) -> dict[str, object]:
    return await model_factory.ping_llm(creds)


@router.get("/prompt-preview")
async def prompt_preview(
    path: ReqStr, inspector: deps.PromptInspectorDep, mode: QStr = "ask"
) -> PromptPreviewResponse:
    return await inspector.inspect_prompt_preview(path, mode=mode)


@router.get("/mcp/servers")
async def list_mcp_servers(
    store: deps.McpConfigStoreDep,
    workspace_path: Annotated[str | None, Query()] = None,
    project_id: Annotated[str | None, Query()] = None,
) -> list[mcp_e.McpServerConfig]:
    return await asyncio.to_thread(
        store.list_servers, workspace_path=workspace_path, project_id=project_id
    )


@router.put("/mcp/servers")
async def upsert_mcp_server(
    body: mcp_e.McpServerUpsertRequest, store: deps.McpConfigStoreDep
) -> mcp_e.McpServerConfig:
    return await asyncio.to_thread(store.upsert_server, body)


@router.delete("/mcp/servers/{scope}/{name}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_mcp_server(
    scope: mcp_e.McpScope,
    name: str,
    store: deps.McpConfigStoreDep,
    workspace_path: Annotated[str | None, Query()] = None,
) -> None:
    await asyncio.to_thread(store.delete_server, scope, name, workspace_path=workspace_path)


@router.patch("/mcp/state")
async def update_mcp_server_state(
    body: mcp_e.McpServerToggleRequest, store: deps.McpConfigStoreDep
) -> mcp_e.McpStateResponse:
    disabled = await asyncio.to_thread(
        store.set_server_enabled, body.project_id, body.name, body.enabled
    )
    return mcp_e.McpStateResponse(project_id=body.project_id, disabled_servers=disabled)


@router.post("/mcp/test")
async def test_mcp_server(
    body: mcp_e.McpTestRequest,
    store: deps.McpConfigStoreDep,
    runtime: deps.McpToolRuntimeDep,
) -> mcp_e.McpTestResult:
    resolved = await asyncio.to_thread(store.resolve_for_test, body)
    return await runtime.test_server(resolved)


@router.get("/ui-quality/state")
async def get_ui_quality_state(
    store: deps.UiQualitySettingsStoreDep,
    runner: deps.SystomicRunnerDep,
    project_id: Annotated[str | None, Query()] = None,
    workspace_path: Annotated[str | None, Query()] = None,
) -> uiq.UiQualityStateResponse:
    def _build() -> uiq.UiQualityStateResponse:
        settings = store.get_settings(project_id)
        status_info = runner.check_status()
        has_custom = bool(
            workspace_path
            and Path(workspace_path).expanduser().is_dir()
            and runner.has_custom_config(Path(workspace_path).expanduser())
        )
        return uiq.UiQualityStateResponse(
            project_id=project_id,
            mode=settings.mode,
            auto_fix=settings.auto_fix,
            max_fix_rounds=settings.max_fix_rounds,
            sidecar_available=status_info.available,
            oxlint_available=status_info.oxlint_available,
            stylelint_available=status_info.stylelint_available,
            systomic_version=status_info.systomic_version,
            target_has_custom_config=has_custom,
            setup_hint=status_info.setup_hint,
        )

    return await asyncio.to_thread(_build)


@router.patch("/ui-quality/state")
async def update_ui_quality_state(
    body: uiq.UiQualityUpdateRequest,
    store: deps.UiQualitySettingsStoreDep,
    runner: deps.SystomicRunnerDep,
) -> uiq.UiQualityStateResponse:
    def _save() -> uiq.UiQualityStateResponse:
        settings = store.update_settings(body)
        status_info = runner.check_status()
        return uiq.UiQualityStateResponse(
            project_id=body.project_id,
            mode=settings.mode,
            auto_fix=settings.auto_fix,
            max_fix_rounds=settings.max_fix_rounds,
            sidecar_available=status_info.available,
            oxlint_available=status_info.oxlint_available,
            stylelint_available=status_info.stylelint_available,
            systomic_version=status_info.systomic_version,
            target_has_custom_config=False,
            setup_hint=status_info.setup_hint,
        )

    return await asyncio.to_thread(_save)
