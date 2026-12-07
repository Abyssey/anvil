from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

SkillScope = Literal["bundled", "global", "workspace"]
CatalogTab = Literal["all-time", "trending", "hot"]

class InstalledSkill(BaseModel):
    name: str
    description: str
    scope: SkillScope
    source_label: str
    path: str
    deletable: bool
    editable: bool = False
    enabled: bool = True
    license: str | None = None
    compatibility: str | None = None
    origin_source: str | None = None
    origin_skill_id: str | None = None
    origin_url: str | None = None
    installed_at: datetime | None = None
class InstalledSkillDetail(InstalledSkill):
    content: str
    files: list[str] = []
class SkillContentUpdateRequest(BaseModel):
    content: str = Field(min_length=1)
    workspace_path: str | None = None
class SkillStateUpdateRequest(BaseModel):
    project_id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    enabled: bool
class SkillStateResponse(BaseModel):
    project_id: str
    disabled_skills: list[str] = Field(default_factory=list)
class RemoteSkillSummary(BaseModel):
    id: str
    source: str
    skill_id: str
    name: str
    installs: int = 0
    is_official: bool = False
    weekly_installs: list[int] = []
    installs_yesterday: int | None = None
    change: int | None = None
class SkillCatalogPage(BaseModel):
    tab: CatalogTab
    page: int
    total: int
    has_more: bool
    skills: list[RemoteSkillSummary] = []
class SkillPreview(BaseModel):
    source: str
    skill_id: str
    name: str
    description: str
    content: str
    license: str | None = None
    compatibility: str | None = None
    files: list[str] = []
class SkillInstallRequest(BaseModel):
    source: str = Field(min_length=3)
    skill_id: str | None = None
    scope: Literal["global", "workspace"] = "global"
    workspace_path: str | None = None


class GitHubDiscoveredSkill(BaseModel):
    skill_id: str
    name: str
    description: str
    path: str
    license: str | None = None
    compatibility: str | None = None
    file_count: int = 1
    content: str


class GitHubInspectRequest(BaseModel):
    url: str = Field(min_length=3)


class GitHubInspectResponse(BaseModel):
    source: str
    ref: str | None = None
    subpath: str | None = None
    repo_url: str
    skills: list[GitHubDiscoveredSkill] = Field(default_factory=list)


class GitHubBatchInstallRequest(BaseModel):
    url: str = Field(min_length=3)
    skill_ids: list[str] | None = None
    scope: Literal["global", "workspace"] = "global"
    workspace_path: str | None = None
    overwrite: bool = True


class GitHubBatchInstallResponse(BaseModel):
    source: str
    ref: str | None = None
    installed: list[InstalledSkill] = Field(default_factory=list)
