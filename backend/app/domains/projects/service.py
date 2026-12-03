"""Application service orchestrating project lifecycle and project memory."""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path

from backend.app.domains.projects import entities as e
from backend.app.domains.projects.memory_store import ProjectMemoryStore
from backend.app.domains.projects.repository import ProjectRepository
from backend.app.shared.errors import DomainError, InvalidWorkspaceError

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class WorkspaceGitMeta:
    path: str
    name: str
    is_git_repo: bool
    branch: str = ""


class ProjectService:
    """Coordinate project registration, workspace metadata sync, and memory lifecycle."""

    def __init__(
        self,
        *,
        default_workspace_path: Path,
        repo: ProjectRepository,
        memory_store: ProjectMemoryStore,
        validate_workspace: Callable[[str], Awaitable[WorkspaceGitMeta]],
        on_delete_project_check: Callable[[str], Awaitable[None]] | None = None,
        on_purge_session: Callable[[str], Awaitable[None]] | None = None,
    ) -> None:
        self._default_workspace_path = default_workspace_path
        self._repo = repo
        self._memory_store = memory_store
        self._validate_workspace = validate_workspace
        self._on_delete_project_check = on_delete_project_check
        self._on_purge_session = on_purge_session

    def project_memory_dir(self, project_id: str) -> Path:
        return self._memory_store.project_dir(project_id)

    async def get_project(self, project_id: str) -> e.Project:
        return await self._repo.get_project(project_id)

    async def list_projects(self) -> list[e.Project]:
        if not (projects := await self._repo.list_projects()):
            return [await self.create_project(str(self._default_workspace_path))]
        out: list[e.Project] = []
        for p in projects:
            try:
                info = await self._validate_workspace(p.path)
                upd = {"name": info.name, "is_git_repo": info.is_git_repo, "branch": info.branch}
                out.append(p.model_copy(update=upd))
            except InvalidWorkspaceError as exc:
                logger.warning(
                    "project.workspace_invalid",
                    extra={
                        "event": "project.workspace_invalid",
                        "project_id": p.id,
                        "detail": exc.message,
                    },
                )
                out.append(p)
        return out

    async def create_project(self, workspace_path: str) -> e.Project:
        info = await self._validate_workspace(workspace_path)
        if existing := await self._repo.get_project_by_path(info.path):
            return existing.model_copy(
                update={"is_git_repo": info.is_git_repo, "branch": info.branch}
            )
        p = e.Project(
            id=uuid.uuid4().hex[:12], name=info.name, path=info.path,
            is_git_repo=info.is_git_repo, branch=info.branch,
        )
        return await self._repo.create_project(p)

    async def resolve_or_create_project(
        self, *, project_id: str | None = None, workspace_path: str | None = None
    ) -> e.Project:
        if project_id:
            return await self._repo.get_project(project_id)
        return await self.create_project(workspace_path or str(self._default_workspace_path))

    async def delete_project(self, project_id: str) -> None:
        if self._on_delete_project_check is not None:
            await self._on_delete_project_check(project_id)
        try:
            deleted_session_ids = await self._repo.delete_project(project_id)
        except DomainError:
            raise
        if self._on_purge_session is not None:
            for sid in deleted_session_ids:
                await self._on_purge_session(sid)
        await asyncio.to_thread(self._memory_store.delete_project_dir, project_id)

    async def get_memory(self, project_id: str) -> e.ProjectMemory:
        proj = await self._repo.get_project(project_id)
        return await asyncio.to_thread(self._memory_store.to_entity, proj)

    async def update_memory(self, project_id: str, content: str) -> e.ProjectMemory:
        proj = await self._repo.get_project(project_id)
        return await asyncio.to_thread(self._memory_store.to_entity, proj, content)

    async def clear_memory(self, project_id: str) -> None:
        proj = await self._repo.get_project(project_id)
        await asyncio.to_thread(self._memory_store.clear, proj.id)
