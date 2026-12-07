"""SQLite persistence repository for the projects domain."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Protocol

from backend.app.domains.workspace import entities as e
from backend.app.shared.errors import ProjectNotFoundError
from backend.app.shared.sqlite import SQLiteDatabase

_PROJ_COLS = "(id,name,path,is_pinned,created_at,updated_at)"
_Proj = e.Project.model_validate


class ProjectRepository(Protocol):
    async def list_projects(self) -> list[e.Project]: ...
    async def get_project(self, project_id: str) -> e.Project: ...
    async def get_project_by_path(self, path: str) -> e.Project | None: ...
    async def create_project(self, project: e.Project) -> e.Project: ...
    async def patch_project(
        self, project: e.Project, *, name: str | None = None, is_pinned: bool | None = None
    ) -> e.Project: ...
    async def delete_project(self, project_id: str) -> None: ...


class SQLiteProjectRepository:
    """Concrete SQLite repository managing the projects table."""

    def __init__(self, db: SQLiteDatabase) -> None:
        self._db = db

    async def list_projects(self) -> list[e.Project]:
        rows = await self._db.fetch_all(
            "SELECT * FROM projects ORDER BY is_pinned DESC, updated_at DESC"
        )
        return [_Proj(dict(r)) for r in rows]

    async def get_project(self, project_id: str) -> e.Project:
        r = await self._db.fetch_one("SELECT * FROM projects WHERE id = ?", (project_id,))
        if r is None:
            raise ProjectNotFoundError(project_id)
        return _Proj(dict(r))

    async def get_project_by_path(self, path: str) -> e.Project | None:
        r = await self._db.fetch_one("SELECT * FROM projects WHERE path = ?", (path,))
        return _Proj(dict(r)) if r else None

    async def create_project(self, project: e.Project) -> e.Project:
        values = (
            project.id,
            project.name,
            project.path,
            int(project.is_pinned),
            project.created_at.isoformat(),
            project.updated_at.isoformat(),
        )
        await self._db.execute(f"INSERT INTO projects {_PROJ_COLS} VALUES (?,?,?,?,?,?)", values)
        return project

    async def patch_project(
        self, project: e.Project, *, name: str | None = None, is_pinned: bool | None = None
    ) -> e.Project:
        updates: dict[str, object] = {}
        db_cols: dict[str, object] = {}
        if name is not None:
            updates["name"] = name
            db_cols["name"] = name
        if is_pinned is not None:
            updates["is_pinned"] = is_pinned
            db_cols["is_pinned"] = int(is_pinned)
        if not db_cols:
            return project
        now = datetime.now(UTC)
        db_cols["updated_at"] = now.isoformat()
        sets = ", ".join(f"{col}=?" for col in db_cols)
        rc = await self._db.execute(
            f"UPDATE projects SET {sets} WHERE id=?", (*db_cols.values(), project.id)
        )
        if rc == 0:
            raise ProjectNotFoundError(project.id)
        return project.model_copy(update={**updates, "updated_at": now})

    async def delete_project(self, project_id: str) -> None:
        if await self._db.execute("DELETE FROM projects WHERE id=?", (project_id,)) == 0:
            raise ProjectNotFoundError(project_id)
