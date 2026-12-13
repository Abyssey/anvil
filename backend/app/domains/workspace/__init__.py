"""Public Deep Module entry point for the workspace vertical slice."""

from __future__ import annotations

from backend.app.domains.workspace.entities import (
    DirectoryBrowseResponse,
    DirectoryEntry,
    FileDiff,
    FilePreview,
    MentionEntry,
    Project,
    ProjectMemory,
    TreeNode,
    WorkspaceDiffResponse,
    WorkspaceInfo,
    WorkspaceSearchMatch,
    WorkspaceSearchResponse,
    WorktreeInfo,
    WorktreeMergeOutcome,
    WorktreeMergePreview,
    WorktreeStatus,
)
from backend.app.domains.workspace.inspector import WorkspaceInspector
from backend.app.domains.workspace.project_memory_store import (
    MAX_PROJECT_MEMORY_BYTES,
    ProjectMemoryStore,
)
from backend.app.domains.workspace.project_repository import (
    ProjectRepository,
    SQLiteProjectRepository,
)
from backend.app.domains.workspace.project_service import ProjectService
from backend.app.domains.workspace.router import projects_router, router
from backend.app.domains.workspace.worktrees import GitWorktreeStore

__all__ = [
    "MAX_PROJECT_MEMORY_BYTES",
    "DirectoryBrowseResponse",
    "DirectoryEntry",
    "FileDiff",
    "FilePreview",
    "MentionEntry",
    "Project",
    "ProjectMemory",
    "ProjectMemoryStore",
    "ProjectRepository",
    "ProjectService",
    "SQLiteProjectRepository",
    "TreeNode",
    "WorkspaceDiffResponse",
    "WorkspaceInfo",
    "WorkspaceInspector",
    "WorkspaceSearchMatch",
    "WorkspaceSearchResponse",
    "GitWorktreeStore",
    "WorktreeInfo",
    "WorktreeMergeOutcome",
    "WorktreeMergePreview",
    "WorktreeStatus",
    "projects_router",
    "router",
]
