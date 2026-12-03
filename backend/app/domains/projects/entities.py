"""Project aggregate and project memory entities."""

from __future__ import annotations

from datetime import UTC, datetime

from pydantic import BaseModel, Field


def _now() -> datetime:
    return datetime.now(UTC)


class Project(BaseModel):
    id: str
    name: str
    path: str
    is_git_repo: bool = False
    branch: str = ""
    created_at: datetime = Field(default_factory=_now)
    updated_at: datetime = Field(default_factory=_now)


class ProjectMemory(BaseModel):
    project_id: str
    content: str = ""
    updated_at: datetime | None = None
    has_repo_agents_md: bool = False
    max_bytes: int = 32 * 1024
