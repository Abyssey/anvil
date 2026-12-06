"""Public Deep Module entry point for the skills vertical slice."""

from __future__ import annotations

from backend.app.domains.skills.entities import (
    InstalledSkill,
    InstalledSkillDetail,
    SkillInstallRequest,
    SkillScope,
)
from backend.app.domains.skills.registry_client import SkillsShClient
from backend.app.domains.skills.router import router
from backend.app.domains.skills.store import SkillStore

__all__ = [
    "InstalledSkill",
    "InstalledSkillDetail",
    "SkillInstallRequest",
    "SkillScope",
    "SkillStore",
    "SkillsShClient",
    "router",
]
