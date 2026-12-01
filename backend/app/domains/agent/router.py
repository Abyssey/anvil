from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query, status
from pydantic import BaseModel, Field

from backend.app.domains.agent import workspace as ws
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
class SaveTraceReportRequest(BaseModel):
    workspace_path: str = Field(min_length=1)
    rel_path: str = Field(min_length=1)
    content: str = Field(min_length=1)


@router.get("/default")
async def default_workspace(config: deps.AppConfigDep, inspector: Inspector) -> ws.WorkspaceInfo:
    return await inspector.validate_workspace(str(config.default_workspace_path))

@router.get("/validate")
async def validate_workspace(path: ReqStr, inspector: Inspector) -> ws.WorkspaceInfo:
    return await inspector.validate_workspace(path)

@router.get("/browse")
async def browse_dirs(inspector: Inspector, path: OptStr = None) -> ws.DirectoryBrowseResponse:
    return await inspector.browse_directories(path)

@router.post("/mkdir", status_code=status.HTTP_201_CREATED)
async def create_dir(body: CreateDirectoryRequest, inspector: Inspector) -> ws.WorkspaceInfo:
    return await inspector.create_directory(body.parent_path, body.name)

@router.get("/tree")
async def list_tree(
    path: ReqStr, inspector: Inspector, rel_path: QStr = "", max_depth: Depth = 3
) -> list[ws.TreeNode]:
    return await inspector.list_tree(path, rel_path=rel_path, max_depth=max_depth)

@router.get("/file")
async def read_file(path: ReqStr, rel_path: ReqStr, inspector: Inspector) -> ws.FilePreview:
    return await inspector.read_file(path, rel_path)

@router.get("/diff")
async def get_workspace_diff(path: ReqStr, inspector: Inspector) -> ws.WorkspaceDiffResponse:
    return await inspector.get_diff(path)

@router.post("/diff/revert")
async def revert_diff(body: RevertWorkspaceDiffRequest, ins: Inspector) -> ws.WorkspaceDiffResponse:
    return await ins.revert_diff(body.path, files=body.files)

@router.post("/llm-ping")
async def ping_llm(creds: deps.LLMCredentialsDep, mf: deps.ModelFactoryDep) -> dict[str, object]:
    return await mf.ping_llm(creds)

@router.post("/trace-report")
async def save_trace(body: SaveTraceReportRequest, ins: Inspector) -> dict[str, str]:
    saved = await ins.save_trace_report(body.workspace_path, body.rel_path, body.content)
    return {"saved_path": saved}

@router.get("/prompt-preview")
async def prompt_preview(
    path: ReqStr, inspector: Inspector, mode: QStr = "ask"
) -> ws.PromptPreviewResponse:
    return await inspector.inspect_prompt_preview(path, mode=mode)
