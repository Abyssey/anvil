"""HTTP endpoints for local workspace navigation, file preview, and Git diff."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from backend.app.domains.workspace import entities as e
from backend.app.shared import dependencies as deps

router = APIRouter(prefix="/api/workspace", tags=["workspace"])
ReqStr = Annotated[str, Query(min_length=1)]
OptStr = Annotated[str | None, Query()]
QStr = Annotated[str, Query()]
Depth = Annotated[int, Query(ge=1, le=6)]
Inspector = deps.WorkspaceInspectorDep


class CreateDirectoryRequest(BaseModel):
    parent_path: str = Field(min_length=1)
    name: str = Field(min_length=1)


class RevertWorkspaceDiffRequest(BaseModel):
    path: str = Field(min_length=1)
    files: list[str] | None = None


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


@router.post("/diff/revert")
async def revert_diff(
    body: RevertWorkspaceDiffRequest, ins: Inspector
) -> e.WorkspaceDiffResponse:
    return await ins.revert_diff(body.path, files=body.files)
