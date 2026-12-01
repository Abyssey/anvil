from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Literal

from pydantic import BaseModel


class ArtifactKind(StrEnum):
    IMPLEMENTATION_PLAN = "implementation_plan"
    TASK = "task"
    WALKTHROUGH = "walkthrough"
class ArtifactDoc(BaseModel):
    kind: ArtifactKind
    title: str
    content: str
    updated_at: datetime
class DiffHunk(BaseModel):
    path: str
    name: str
    old_start: int
    old_count: int
    new_start: int
    new_count: int
    header: str
    lines: list[str] = []
class FileDiff(BaseModel):
    path: str
    status: Literal["modified", "added", "deleted", "renamed", "untracked"]
    hunks: list[DiffHunk] = []
    preview_content: str | None = None
class FileHunks(BaseModel):
    path: str
    hunks: list[str] = []
class WalkthroughChunk(BaseModel):
    id: str
    title: str
    explanation: str
    file_hunks: list[FileHunks] = []
class WalkthroughPlan(BaseModel):
    git_head: str = ""
    chunks: list[WalkthroughChunk] = []
    other_files: list[str] = []
