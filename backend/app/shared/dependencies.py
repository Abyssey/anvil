from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Annotated

from fastapi import Depends, Request

from backend.app.shared.config import AppConfig
from backend.app.shared.http import extract_llm_credentials
from backend.app.shared.llm_credentials import LLMCredentials

if TYPE_CHECKING:
    from backend.app.domains.agent.harness import DeepAgentHarness
    from backend.app.domains.agent.model_adapter import ModelFactory
    from backend.app.domains.agent.workspace import WorkspaceInspector
    from backend.app.domains.artifacts.store import ArtifactStore
    from backend.app.domains.sessions.repository import SessionRepository
    from backend.app.domains.sessions.service import SessionService
    from backend.app.domains.skills.store import SkillStore

@dataclass
class AppContainer:
    config: AppConfig
    session_repo: SessionRepository
    artifact_store: ArtifactStore
    workspace_inspector: WorkspaceInspector
    model_factory: ModelFactory
    harness: DeepAgentHarness
    session_service: SessionService
    skill_store: SkillStore

def _attr(name: str) -> Callable[[Request], object]:
    def _dep(request: Request) -> object:
        return getattr(request.app.state.container, name)
    return _dep
def get_skill_store(request: Request) -> SkillStore:
    return request.app.state.container.skill_store

AppConfigDep = Annotated[AppConfig, Depends(_attr("config"))]
SessionServiceDep = Annotated["SessionService", Depends(_attr("session_service"))]
ArtifactStoreDep = Annotated["ArtifactStore", Depends(_attr("artifact_store"))]
WorkspaceInspectorDep = Annotated["WorkspaceInspector", Depends(_attr("workspace_inspector"))]
ModelFactoryDep = Annotated["ModelFactory", Depends(_attr("model_factory"))]
SkillStoreDep = Annotated["SkillStore", Depends(get_skill_store)]
LLMCredentialsDep = Annotated[LLMCredentials, Depends(extract_llm_credentials)]
