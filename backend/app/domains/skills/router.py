"""Thin HTTP endpoints for installed skills, offline uploads, and skills.sh catalog operations."""

from __future__ import annotations

import asyncio
from typing import Annotated, Literal

from fastapi import APIRouter, File, Form, Query, UploadFile, status

from backend.app.domains.skills import entities as e
from backend.app.domains.skills.store import SkillUploadRequest
from backend.app.domains.skills.upload_parser import MAX_UPLOAD_BYTES
from backend.app.shared.dependencies import SkillStoreDep
from backend.app.shared.errors import DomainError

router = APIRouter(prefix="/api/skills", tags=["skills"])


@router.get("/installed")
async def list_installed_skills(
    store: SkillStoreDep,
    workspace_path: Annotated[str | None, Query()] = None,
    project_id: Annotated[str | None, Query()] = None,
) -> list[e.InstalledSkill]:
    return await asyncio.to_thread(
        store.list_installed, workspace_path=workspace_path, project_id=project_id
    )


@router.get("/installed/{scope}/{name}")
async def get_installed_skill_detail(
    scope: e.SkillScope, name: str, store: SkillStoreDep,
    workspace_path: Annotated[str | None, Query()] = None,
    project_id: Annotated[str | None, Query()] = None,
) -> e.InstalledSkillDetail:
    return await asyncio.to_thread(
        store.get_installed_detail,
        scope,
        name,
        workspace_path=workspace_path,
        project_id=project_id,
    )


@router.put("/installed/{scope}/{name}")
async def update_installed_skill_content(
    scope: e.SkillScope, name: str, body: e.SkillContentUpdateRequest, store: SkillStoreDep,
    project_id: Annotated[str | None, Query()] = None,
) -> e.InstalledSkillDetail:
    return await store.update_content(
        scope, name, body.content, workspace_path=body.workspace_path, project_id=project_id
    )


@router.patch("/state")
async def update_project_skill_state(
    body: e.SkillStateUpdateRequest, store: SkillStoreDep
) -> e.SkillStateResponse:
    disabled = await asyncio.to_thread(
        store.set_skill_enabled, body.project_id, body.name, body.enabled
    )
    return e.SkillStateResponse(project_id=body.project_id, disabled_skills=disabled)


@router.get("/catalog")
async def browse_skills_catalog(
    store: SkillStoreDep, tab: Annotated[e.CatalogTab, Query()] = "all-time",
    page: Annotated[int, Query(ge=0)] = 0,
) -> e.SkillCatalogPage:
    return await store.browse_catalog(tab=tab, page=page)


@router.get("/search")
async def search_skills_catalog(
    store: SkillStoreDep, q: Annotated[str, Query(min_length=2)],
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
) -> list[e.RemoteSkillSummary]:
    return await store.search_catalog(query=q, limit=limit)


@router.get("/preview")
async def preview_remote_skill(
    store: SkillStoreDep, source: Annotated[str, Query(min_length=3)],
    skill_id: Annotated[str | None, Query()] = None,
) -> e.SkillPreview:
    return await store.preview_remote(source=source, skill_id=skill_id)


@router.post("/install", status_code=status.HTTP_201_CREATED)
async def install_skill(body: e.SkillInstallRequest, store: SkillStoreDep) -> e.InstalledSkill:
    return await store.install(body)


@router.post("/github/inspect")
async def inspect_github_skills(
    body: e.GitHubInspectRequest, store: SkillStoreDep
) -> e.GitHubInspectResponse:
    return await store.inspect_github(url=body.url)


@router.post("/github/install", status_code=status.HTTP_201_CREATED)
async def install_github_skills(
    body: e.GitHubBatchInstallRequest, store: SkillStoreDep
) -> e.GitHubBatchInstallResponse:
    return await store.install_from_github(body)


@router.post("/upload", status_code=status.HTTP_201_CREATED)
async def upload_skill(
    store: SkillStoreDep,
    file: Annotated[UploadFile, File()],
    scope: Annotated[Literal["global", "workspace"], Form()] = "global",
    workspace_path: Annotated[str | None, Form()] = None,
    overwrite: Annotated[bool, Form()] = False,
    skill_id: Annotated[str | None, Form()] = None,
) -> e.InstalledSkill:
    buf = bytearray()
    while chunk := await file.read(65536):
        buf.extend(chunk)
        if len(buf) > MAX_UPLOAD_BYTES:
            raise DomainError("Uploaded file exceeds 10 MiB limit.", 413, "SKILL_TOO_LARGE")
    return await store.upload(
        SkillUploadRequest(
            filename=file.filename or "upload.zip",
            raw_bytes=bytes(buf),
            scope=scope,
            workspace_path=workspace_path,
            overwrite=overwrite,
            skill_id=skill_id,
        )
    )


@router.delete("/{scope}/{name}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_skill(
    scope: e.SkillScope, name: str, store: SkillStoreDep,
    workspace_path: Annotated[str | None, Query()] = None,
) -> None:
    await store.delete(scope, name, workspace_path=workspace_path)
