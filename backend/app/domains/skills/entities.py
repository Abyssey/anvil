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
    license: str | None = None
    compatibility: str | None = None
    origin_source: str | None = None
    origin_skill_id: str | None = None
    origin_url: str | None = None
    installed_at: datetime | None = None
class InstalledSkillDetail(InstalledSkill):
    content: str
    files: list[str] = []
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
