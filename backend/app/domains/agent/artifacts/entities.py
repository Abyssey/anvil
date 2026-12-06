"""Artifact domain entities plus re-exported shared diff schemas."""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum

from pydantic import BaseModel

from backend.app.shared.diff_types import DiffHunk, DiffStatus, FileDiff

__all__ = [
    "ArtifactDoc",
    "ArtifactKind",
    "ArtifactVersion",
    "DiffHunk",
    "DiffStatus",
    "FileDiff",
    "FileHunks",
    "WalkthroughChunk",
    "WalkthroughPlan",
]


class ArtifactKind(StrEnum):
    IMPLEMENTATION_PLAN = "implementation_plan"
    TASK = "task"
    WALKTHROUGH = "walkthrough"


class ArtifactDoc(BaseModel):
    kind: ArtifactKind
    title: str
    content: str
    updated_at: datetime


class ArtifactVersion(BaseModel):
    version: int
    content: str
    created_at: datetime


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
