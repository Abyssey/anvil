"""FastAPI application dependency container and Annotated Depends aliases."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Annotated

from fastapi import Depends, Request

from backend.app.shared.config import AppConfig
from backend.app.shared.http import extract_llm_credentials
from backend.app.shared.llm_credentials import LLMCredentials

if TYPE_CHECKING:
    from backend.app.domains.agent import (
        ArtifactStore,
        DeepAgentHarness,
        McpConfigStore,
        McpToolRuntime,
        ModelFactory,
        PromptInspector,
        SystomicRunner,
        UiQualitySettingsStore,
    )
    from backend.app.domains.sessions import SessionService
    from backend.app.domains.skills import SkillStore
    from backend.app.domains.workspace import ProjectService, WorkspaceInspector


@dataclass
class AppContainer:
    config: AppConfig
    artifact_store: ArtifactStore
    workspace_inspector: WorkspaceInspector
    prompt_inspector: PromptInspector
    model_factory: ModelFactory
    harness: DeepAgentHarness
    project_service: ProjectService
    session_service: SessionService
    skill_store: SkillStore
    mcp_store: McpConfigStore
    mcp_runtime: McpToolRuntime
    ui_quality_store: UiQualitySettingsStore
    ui_quality_runner: SystomicRunner


def _attr(name: str) -> Callable[[Request], object]:
    def _dep(request: Request) -> object:
        return getattr(request.app.state.container, name)
    return _dep


def get_skill_store(request: Request) -> SkillStore:
    return request.app.state.container.skill_store


AppConfigDep = Annotated[AppConfig, Depends(_attr("config"))]
ProjectServiceDep = Annotated["ProjectService", Depends(_attr("project_service"))]
SessionServiceDep = Annotated["SessionService", Depends(_attr("session_service"))]
ArtifactStoreDep = Annotated["ArtifactStore", Depends(_attr("artifact_store"))]
WorkspaceInspectorDep = Annotated["WorkspaceInspector", Depends(_attr("workspace_inspector"))]
PromptInspectorDep = Annotated["PromptInspector", Depends(_attr("prompt_inspector"))]
ModelFactoryDep = Annotated["ModelFactory", Depends(_attr("model_factory"))]
SkillStoreDep = Annotated["SkillStore", Depends(get_skill_store)]
McpConfigStoreDep = Annotated["McpConfigStore", Depends(_attr("mcp_store"))]
McpToolRuntimeDep = Annotated["McpToolRuntime", Depends(_attr("mcp_runtime"))]
UiQualitySettingsStoreDep = Annotated[
    "UiQualitySettingsStore", Depends(_attr("ui_quality_store"))
]
SystomicRunnerDep = Annotated["SystomicRunner", Depends(_attr("ui_quality_runner"))]
LLMCredentialsDep = Annotated[LLMCredentials, Depends(extract_llm_credentials)]
