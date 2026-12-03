"""SQLite persistence repository for the projects domain."""

from __future__ import annotations

from typing import Protocol

from backend.app.domains.projects import entities as e
from backend.app.shared.errors import ProjectNotFoundError
from backend.app.shared.sqlite import SQLiteDatabase

_PROJ_COLS = "(id,name,path,created_at,updated_at)"
_Proj = e.Project.model_validate


class ProjectRepository(Protocol):
    async def list_projects(self) -> list[e.Project]: ...
    async def get_project(self, project_id: str) -> e.Project: ...
    async def get_project_by_path(self, path: str) -> e.Project | None: ...
    async def create_project(self, project: e.Project) -> e.Project: ...
    async def delete_project(self, project_id: str) -> list[str]: ...


class SQLiteProjectRepository:
    """Concrete SQLite repository managing the projects table."""

    def __init__(self, db: SQLiteDatabase) -> None:
        self._db = db

    async def list_projects(self) -> list[e.Project]:
        rows = await self._db.fetch_all("SELECT * FROM projects ORDER BY updated_at DESC")
        return [_Proj(dict(r)) for r in rows]

    async def get_project(self, project_id: str) -> e.Project:
        r = await self._db.fetch_one("SELECT * FROM projects WHERE id = ?", (project_id,))
        if r is None:
            raise ProjectNotFoundError(project_id)
        return _Proj(dict(r))

    async def get_project_by_path(self, path: str) -> e.Project | None:
        r = await self._db.fetch_one("SELECT * FROM projects WHERE path = ?", (path,))
        return _Proj(dict(r)) if r else None

    async def create_project(self, p: e.Project) -> e.Project:
        vals = (p.id, p.name, p.path, p.created_at.isoformat(), p.updated_at.isoformat())
        await self._db.execute(f"INSERT INTO projects {_PROJ_COLS} VALUES (?,?,?,?,?)", vals)
        return p

    async def delete_project(self, project_id: str) -> list[str]:
        async with self._db.connect() as db:
            async with db.execute("SELECT id FROM sessions WHERE project_id=?", (project_id,)) as c:
                sids = [str(r["id"]) for r in await c.fetchall()]
            await db.execute("DELETE FROM sessions WHERE project_id=?", (project_id,))
            if (await db.execute("DELETE FROM projects WHERE id=?", (project_id,))).rowcount == 0:
                raise ProjectNotFoundError(project_id)
            await db.commit()
        return sids
