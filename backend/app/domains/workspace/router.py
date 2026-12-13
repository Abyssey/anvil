"""HTTP endpoints for project registry, workspace navigation, file preview, and Git diff."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Body, Query, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from backend.app.domains.workspace import entities as e
from backend.app.shared import dependencies as deps

projects_router = APIRouter(prefix="/api/projects", tags=["projects"])
router = APIRouter(prefix="/api/workspace", tags=["workspace"])
ReqStr = Annotated[str, Query(min_length=1)]
OptStr = Annotated[str | None, Query()]
QStr = Annotated[str, Query()]
Depth = Annotated[int, Query(ge=1, le=6)]
Inspector = deps.WorkspaceInspectorDep


@projects_router.get("")
async def list_projects(svc: deps.ProjectServiceDep) -> list[e.Project]:
    return await svc.list_projects()


class UpdateProjectRequest(BaseModel):
    name: str | None = None
    is_pinned: bool | None = None


@projects_router.post("", status_code=status.HTTP_201_CREATED)
async def create_project(
    path: Annotated[str, Body(embed=True, min_length=1)], svc: deps.ProjectServiceDep
) -> e.Project:
    return await svc.create_project(path)


@projects_router.patch("/{project_id}")
async def update_project(
    project_id: str, body: UpdateProjectRequest, svc: deps.ProjectServiceDep
) -> e.Project:
    return await svc.update_project(project_id, name=body.name, is_pinned=body.is_pinned)


@projects_router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_project(
    project_id: str,
    svc: deps.ProjectServiceDep,
    delete_workspace: Annotated[bool, Query()] = False,
) -> None:
    await svc.delete_project(project_id, delete_workspace=delete_workspace)


@projects_router.get("/{project_id}/memory")
async def get_project_memory(project_id: str, svc: deps.ProjectServiceDep) -> e.ProjectMemory:
    return await svc.get_memory(project_id)


@projects_router.put("/{project_id}/memory")
async def update_project_memory(
    project_id: str, content: Annotated[str, Body(embed=True)], svc: deps.ProjectServiceDep
) -> e.ProjectMemory:
    return await svc.update_memory(project_id, content)


@projects_router.delete("/{project_id}/memory", status_code=status.HTTP_204_NO_CONTENT)
async def clear_project_memory(project_id: str, svc: deps.ProjectServiceDep) -> None:
    await svc.clear_memory(project_id)


class CreateDirectoryRequest(BaseModel):
    parent_path: str = Field(min_length=1)
    name: str = Field(min_length=1)


class RevertWorkspaceDiffRequest(BaseModel):
    path: str = Field(min_length=1)
    files: list[str] | None = None


class WriteWorkspaceFileRequest(BaseModel):
    path: str = Field(min_length=1)
    rel_path: str = Field(min_length=1)
    content: str
    create_only: bool = False


class CreateWorkspaceFolderRequest(BaseModel):
    path: str = Field(min_length=1)
    rel_path: str = Field(min_length=1)


class MoveWorkspaceEntryRequest(BaseModel):
    path: str = Field(min_length=1)
    src_path: str = Field(min_length=1)
    dst_path: str = Field(min_length=1)


@router.get("/default")
async def default_workspace(config: deps.AppConfigDep, inspector: Inspector) -> e.WorkspaceInfo:
    return await inspector.validate_workspace(str(config.default_workspace_path))


@router.get("/validate")
async def validate_workspace(path: ReqStr, inspector: Inspector) -> e.WorkspaceInfo:
    return await inspector.validate_workspace(path)


@router.get("/browse")
async def browse_dirs(inspector: Inspector, path: OptStr = None) -> e.DirectoryBrowseResponse:
    return await inspector.browse_directories(path)


@router.post("/mkdir", status_code=status.HTTP_201_CREATED)
async def create_dir(body: CreateDirectoryRequest, inspector: Inspector) -> e.WorkspaceInfo:
    return await inspector.create_directory(body.parent_path, body.name)


@router.get("/tree")
async def list_tree(
    path: ReqStr, inspector: Inspector, rel_path: QStr = "", max_depth: Depth = 3
) -> list[e.TreeNode]:
    return await inspector.list_tree(path, rel_path=rel_path, max_depth=max_depth)


@router.get("/file")
async def read_file(path: ReqStr, rel_path: ReqStr, inspector: Inspector) -> e.FilePreview:
    return await inspector.read_file(path, rel_path)


@router.put("/file")
async def write_file(body: WriteWorkspaceFileRequest, inspector: Inspector) -> e.FilePreview:
    return await inspector.write_file(
        body.path, body.rel_path, body.content, create_only=body.create_only
    )


@router.post("/folder", status_code=status.HTTP_201_CREATED)
async def create_folder(body: CreateWorkspaceFolderRequest, inspector: Inspector) -> e.TreeNode:
    return await inspector.create_folder(body.path, body.rel_path)


@router.post("/move")
async def move_entry(body: MoveWorkspaceEntryRequest, inspector: Inspector) -> dict[str, str]:
    src, dst = await inspector.move_entry(body.path, body.src_path, body.dst_path)
    return {"src_path": src, "dst_path": dst}


@router.delete("/file", status_code=status.HTTP_204_NO_CONTENT)
async def delete_entry(path: ReqStr, rel_path: ReqStr, inspector: Inspector) -> None:
    await inspector.delete_entry(path, rel_path)


@router.get("/download")
async def download_file(path: ReqStr, rel_path: ReqStr, inspector: Inspector) -> FileResponse:
    target = await inspector.resolve_download_file(path, rel_path)
    return FileResponse(
        path=target,
        filename=target.name,
        content_disposition_type="attachment",
        headers={"X-Content-Type-Options": "nosniff"},
    )


@router.get("/diff")
async def get_workspace_diff(path: ReqStr, inspector: Inspector) -> e.WorkspaceDiffResponse:
    return await inspector.get_diff(path)


@router.get("/search")
async def search_workspace(
    path: ReqStr,
    q: Annotated[str, Query(min_length=2, max_length=200)],
    inspector: Inspector,
    limit: Annotated[int, Query(ge=1, le=100)] = 40,
) -> e.WorkspaceSearchResponse:
    return await inspector.search_workspace(path, q, limit=limit)


@router.get("/paths")
async def list_mention_paths(
    path: ReqStr,
    inspector: Inspector,
    q: QStr = "",
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[e.MentionEntry]:
    return await inspector.list_mention_paths(path, query=q, limit=limit)


@router.post("/diff/revert")
async def revert_diff(
    body: RevertWorkspaceDiffRequest, ins: Inspector
) -> e.WorkspaceDiffResponse:
    return await ins.revert_diff(body.path, files=body.files)
