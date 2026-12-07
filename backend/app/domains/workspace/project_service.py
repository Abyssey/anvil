"""Application service orchestrating project lifecycle and project memory."""

from __future__ import annotations

import asyncio
import errno
import logging
import os
import shutil
import time
import uuid
from collections.abc import Awaitable, Callable
from contextlib import suppress
from pathlib import Path

from backend.app.domains.workspace import entities as e
from backend.app.domains.workspace.project_memory_store import ProjectMemoryStore
from backend.app.domains.workspace.project_repository import ProjectRepository
from backend.app.shared.errors import DomainError, InvalidWorkspaceError

logger = logging.getLogger(__name__)

_TRANSIENT_RM_ERRNOS = frozenset({errno.EBUSY, errno.ENOTEMPTY})


def _handle_remove_readonly(func: Callable[[str], object], path: str, exc: BaseException) -> None:
    if isinstance(exc, PermissionError):
        with suppress(OSError):
            os.chmod(path, 0o700)
        func(path)
        return
    raise exc


def _remove_directory_tree(target: Path) -> None:
    """Recursively delete a workspace tree, retrying brief NAS lock contention."""
    for attempt in range(3):
        try:
            shutil.rmtree(target, onexc=_handle_remove_readonly)
            return
        except OSError as exc:
            if exc.errno in _TRANSIENT_RM_ERRNOS and attempt < 2 and target.exists():
                time.sleep(0.15)
                continue
            raise


class ProjectService:
    """Coordinate project registration, workspace metadata sync, and memory lifecycle."""

    def __init__(
        self,
        *,
        default_workspace_path: Path,
        repo: ProjectRepository,
        memory_store: ProjectMemoryStore,
        validate_workspace: Callable[[str], Awaitable[e.WorkspaceInfo]],
        data_dir: Path | None = None,
        on_delete_project_check: Callable[[str], Awaitable[None]] | None = None,
        on_purge_project_sessions: Callable[[str, bool], Awaitable[None]] | None = None,
    ) -> None:
        self._default_workspace_path = default_workspace_path
        self._data_dir = data_dir.resolve() if data_dir is not None else None
        self._repo = repo
        self._memory_store = memory_store
        self._validate_workspace = validate_workspace
        self._on_delete_project_check = on_delete_project_check
        self._on_purge_project_sessions = on_purge_project_sessions

    def bind_session_hooks(
        self,
        *,
        on_delete_project_check: Callable[[str], Awaitable[None]],
        on_purge_project_sessions: Callable[[str, bool], Awaitable[None]],
    ) -> None:
        """Bind session-domain cleanup callbacks after both services are instantiated."""
        self._on_delete_project_check = on_delete_project_check
        self._on_purge_project_sessions = on_purge_project_sessions

    def project_memory_dir(self, project_id: str) -> Path:
        return self._memory_store.project_dir(project_id)

    async def get_project(self, project_id: str) -> e.Project:
        return await self._repo.get_project(project_id)

    async def _sync_project_meta(self, project: e.Project) -> e.Project:
        try:
            workspace_info = await self._validate_workspace(project.path)
            updates = {
                "name": project.name.strip() or workspace_info.name,
                "is_git_repo": workspace_info.is_git_repo,
                "branch": workspace_info.branch,
            }
            return project.model_copy(update=updates)
        except InvalidWorkspaceError as exc:
            logger.warning(
                "project.workspace_invalid",
                extra={
                    "event": "project.workspace_invalid",
                    "project_id": project.id,
                    "detail": exc.message,
                },
            )
            return project

    async def list_projects(self) -> list[e.Project]:
        if not (projects := await self._repo.list_projects()):
            return [await self.create_project(str(self._default_workspace_path))]
        return list(await asyncio.gather(*(self._sync_project_meta(p) for p in projects)))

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

    async def update_project(
        self, project_id: str, *, name: str | None = None, is_pinned: bool | None = None
    ) -> e.Project:
        project = await self._repo.get_project(project_id)
        clean_name: str | None = None
        if name is not None:
            clean_name = name.strip()
            if not clean_name:
                raise DomainError(
                    "Project name cannot be empty.", status_code=422, code="INVALID_PROJECT_NAME"
                )
            if len(clean_name) > 80:
                raise DomainError(
                    "Project name must be 80 characters or fewer.",
                    status_code=422,
                    code="INVALID_PROJECT_NAME",
                )
        if clean_name is None and is_pinned is None:
            return await self._sync_project_meta(project)
        updated = await self._repo.patch_project(project, name=clean_name, is_pinned=is_pinned)
        return await self._sync_project_meta(updated)

    def _assert_workspace_deletable(
        self, project: e.Project, all_projects: list[e.Project]
    ) -> Path:
        raw = Path(project.path).expanduser()
        if raw.is_symlink():
            raise DomainError(
                f"Refusing to delete symlinked workspace path: {raw}",
                status_code=400,
                code="WORKSPACE_DELETE_FORBIDDEN",
            )
        target = raw.resolve()
        if target.exists() and not target.is_dir():
            raise DomainError(
                f"Refusing to delete non-directory workspace path: {target}",
                status_code=400,
                code="WORKSPACE_DELETE_FORBIDDEN",
            )
        if target == target.parent or len(target.parts) <= 2:
            raise DomainError(
                f"Refusing to delete root or top-level system directory: {target}",
                status_code=400,
                code="WORKSPACE_DELETE_FORBIDDEN",
            )
        protected_roots = [
            Path.home().resolve(),
            self._default_workspace_path.resolve(),
            Path.cwd().resolve(),
        ]
        if self._data_dir is not None:
            protected_roots.append(self._data_dir)
        for protected in protected_roots:
            if target == protected or target in protected.parents:
                raise DomainError(
                    f"Refusing to delete protected directory: {target}",
                    status_code=400,
                    code="WORKSPACE_DELETE_FORBIDDEN",
                )
        for other in all_projects:
            if other.id == project.id:
                continue
            other_path = Path(other.path).expanduser().resolve()
            if other_path == target or target in other_path.parents:
                raise DomainError(
                    f"Cannot delete folder containing another registered project "
                    f"({other.name}): {target}",
                    status_code=409,
                    code="WORKSPACE_IN_USE",
                )
        return target

    async def delete_project(self, project_id: str, *, delete_workspace: bool = False) -> None:
        if self._on_delete_project_check is not None:
            await self._on_delete_project_check(project_id)
        project = await self._repo.get_project(project_id)
        target: Path | None = None
        if delete_workspace:
            all_projects = await self._repo.list_projects()
            target = self._assert_workspace_deletable(project, all_projects)
        if self._on_purge_project_sessions is not None:
            await self._on_purge_project_sessions(project_id, delete_workspace)
        if target is not None and await asyncio.to_thread(target.exists):
            try:
                await asyncio.to_thread(_remove_directory_tree, target)
            except OSError as exc:
                raise DomainError(
                    f"Failed to delete workspace folder '{target}': {exc}",
                    status_code=400,
                    code="WORKSPACE_DELETE_FAILED",
                ) from exc
        await self._repo.delete_project(project_id)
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
