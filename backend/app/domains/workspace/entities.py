"""Workspace domain entities (stdlib + pydantic + shared diff schemas)."""

from __future__ import annotations

from pydantic import BaseModel, Field

from backend.app.shared.diff_types import DiffHunk, DiffStatus, FileDiff

__all__ = [
    "DiffHunk",
    "DiffStatus",
    "DirectoryBrowseResponse",
    "DirectoryEntry",
    "FileDiff",
    "FilePreview",
    "TreeNode",
    "WorkspaceDiffResponse",
    "WorkspaceInfo",
]


class WorkspaceInfo(BaseModel):
    path: str
    name: str
    is_git_repo: bool
    branch: str = ""


class TreeNode(BaseModel):
    name: str
    path: str
    is_dir: bool
    size: int = 0
    children: list[TreeNode] = Field(default_factory=list)


class FilePreview(BaseModel):
    path: str
    content: str
    is_binary: bool = False
    truncated: bool = False
    size: int = 0


class WorkspaceDiffResponse(BaseModel):
    workspace_path: str
    branch: str = ""
    git_head: str = ""
    files: list[FileDiff] = Field(default_factory=list)


class DirectoryEntry(BaseModel):
    name: str
    path: str
    is_git_repo: bool = False


class DirectoryBrowseResponse(BaseModel):
    current_path: str
    parent_path: str | None = None
    is_git_repo: bool = False
    branch: str = ""
    directories: list[DirectoryEntry] = Field(default_factory=list)
