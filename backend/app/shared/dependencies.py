"""FastAPI application dependency container and Annotated Depends aliases."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Annotated

from fastapi import Depends, Request

from backend.app.shared.config import AppConfig
from backend.app.shared.http import extract_llm_credentials
from backend.app.shared.llm_credentials import LLMCredentials
from backend.app.shared.sqlite import SQLiteDatabase

if TYPE_CHECKING:
    from backend.app.domains.agent.harness import DeepAgentHarness
    from backend.app.domains.agent.model_adapter import ModelFactory
    from backend.app.domains.agent.prompt_inspector import PromptInspector
    from backend.app.domains.artifacts.store import ArtifactStore
    from backend.app.domains.projects.repository import ProjectRepository
    from backend.app.domains.projects.service import ProjectService
    from backend.app.domains.sessions.repository import SessionRepository
    from backend.app.domains.sessions.service import SessionService
    from backend.app.domains.skills.store import SkillStore
    from backend.app.domains.workspace.inspector import WorkspaceInspector


@dataclass
class AppContainer:
    config: AppConfig
    db: SQLiteDatabase
    project_repo: ProjectRepository
    session_repo: SessionRepository
    artifact_store: ArtifactStore
    workspace_inspector: WorkspaceInspector
    prompt_inspector: PromptInspector
    model_factory: ModelFactory
    harness: DeepAgentHarness
    project_service: ProjectService
    session_service: SessionService
    skill_store: SkillStore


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
LLMCredentialsDep = Annotated[LLMCredentials, Depends(extract_llm_credentials)]
