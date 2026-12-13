"""Workspace & project domain entities (stdlib + pydantic + shared diff schemas)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, Field

from backend.app.shared.diff_types import DiffHunk, DiffStatus, FileDiff

__all__ = [
    "DiffHunk",
    "DiffStatus",
    "DirectoryBrowseResponse",
    "DirectoryEntry",
    "FileDiff",
    "FilePreview",
    "MentionEntry",
    "Project",
    "ProjectMemory",
    "TreeNode",
    "WorkspaceDiffResponse",
    "WorkspaceInfo",
    "WorkspaceSearchMatch",
    "WorkspaceSearchResponse",
    "WorktreeInfo",
    "WorktreeMergeOutcome",
    "WorktreeMergePreview",
    "WorktreeStatus",
]


def _now() -> datetime:
    return datetime.now(UTC)


class Project(BaseModel):
    id: str
    name: str
    path: str
    is_pinned: bool = False
    is_git_repo: bool = False
    branch: str = ""
    created_at: datetime = Field(default_factory=_now)
    updated_at: datetime = Field(default_factory=_now)


class ProjectMemory(BaseModel):
    project_id: str
    content: str = ""
    updated_at: datetime | None = None
    has_repo_agents_md: bool = False
    max_bytes: int = 32 * 1024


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


class WorktreeInfo(BaseModel):
    path: str
    branch: str
    base_commit: str


class WorktreeStatus(BaseModel):
    dirty: bool = False
    changed_files: int = 0
    ahead: int = 0


class WorktreeMergePreview(BaseModel):
    branch: str
    target_branch: str
    target_path: str
    uncommitted_files: list[str] = Field(default_factory=list)
    ahead_commits: int = 0
    behind_commits: int = 0
    target_dirty: bool = False
    has_conflicts: bool = False
    conflict_files: list[str] = Field(default_factory=list)
    diff_stat: str = ""
    can_merge: bool = False
    suggested_commit_message: str = ""


class WorktreeMergeOutcome(BaseModel):
    merged_commit: str
    target_branch: str
    cleaned_up: bool


class WorkspaceSearchMatch(BaseModel):
    path: str
    line: int | None = None
    text: str = ""
    kind: Literal["file", "content"] = "content"


class WorkspaceSearchResponse(BaseModel):
    workspace_path: str
    query: str
    matches: list[WorkspaceSearchMatch] = Field(default_factory=list)
    truncated: bool = False


class MentionEntry(BaseModel):
    path: str
    kind: Literal["file", "dir"]
    size_bytes: int | None = None
