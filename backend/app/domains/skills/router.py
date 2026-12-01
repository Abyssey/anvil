from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query, status

from backend.app.domains.skills import entities as e
from backend.app.domains.skills.registry_client import normalize_skill_source_input
from backend.app.shared.dependencies import SkillStoreDep

router = APIRouter(prefix="/api/skills", tags=["skills"])

@router.get("/installed")
async def list_installed_skills(
    store: SkillStoreDep, workspace_path: Annotated[str | None, Query()] = None
) -> list[e.InstalledSkill]:
    return store.list_installed(workspace_path=workspace_path)
@router.get("/installed/{scope}/{name}")
async def get_installed_skill_detail(
    scope: e.SkillScope, name: str, store: SkillStoreDep,
    workspace_path: Annotated[str | None, Query()] = None,
) -> e.InstalledSkillDetail:
    return store.get_installed_detail(scope, name, workspace_path=workspace_path)
@router.get("/catalog")
async def browse_skills_catalog(
    store: SkillStoreDep, tab: Annotated[e.CatalogTab, Query()] = "all-time",
    page: Annotated[int, Query(ge=0)] = 0,
) -> e.SkillCatalogPage:
    return await store.registry.browse(tab=tab, page=page)
@router.get("/search")
async def search_skills_catalog(
    store: SkillStoreDep, q: Annotated[str, Query(min_length=2)],
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
) -> list[e.RemoteSkillSummary]:
    return await store.registry.search(query=q, limit=limit)
@router.get("/preview")
async def preview_remote_skill(
    store: SkillStoreDep, source: Annotated[str, Query(min_length=3)],
    skill_id: Annotated[str | None, Query()] = None,
) -> e.SkillPreview:
    src, sid = normalize_skill_source_input(source, skill_id)
    return await store.registry.preview_remote_skill(source=src, skill_id=sid)
@router.post("/install", status_code=status.HTTP_201_CREATED)
async def install_skill(body: e.SkillInstallRequest, store: SkillStoreDep) -> e.InstalledSkill:
    return await store.install(body)
@router.delete("/{scope}/{name}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_skill(
    scope: e.SkillScope, name: str, store: SkillStoreDep,
    workspace_path: Annotated[str | None, Query()] = None,
) -> None:
    await store.delete(scope, name, workspace_path=workspace_path)
