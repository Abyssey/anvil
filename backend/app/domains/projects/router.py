"""HTTP endpoints for project management and project memory."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Body, Query, status

from backend.app.domains.projects import entities as e
from backend.app.shared.dependencies import ProjectServiceDep

router = APIRouter(prefix="/api/projects", tags=["projects"])


@router.get("")
async def list_projects(svc: ProjectServiceDep) -> list[e.Project]:
    return await svc.list_projects()


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_project(
    path: Annotated[str, Body(embed=True, min_length=1)], svc: ProjectServiceDep
) -> e.Project:
    return await svc.create_project(path)


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_project(
    project_id: str,
    svc: ProjectServiceDep,
    delete_workspace: Annotated[bool, Query()] = False,
) -> None:
    await svc.delete_project(project_id, delete_workspace=delete_workspace)


@router.get("/{project_id}/memory")
async def get_project_memory(project_id: str, svc: ProjectServiceDep) -> e.ProjectMemory:
    return await svc.get_memory(project_id)


@router.put("/{project_id}/memory")
async def update_project_memory(
    project_id: str, content: Annotated[str, Body(embed=True)], svc: ProjectServiceDep
) -> e.ProjectMemory:
    return await svc.update_memory(project_id, content)


@router.delete("/{project_id}/memory", status_code=status.HTTP_204_NO_CONTENT)
async def clear_project_memory(project_id: str, svc: ProjectServiceDep) -> None:
    await svc.clear_memory(project_id)
