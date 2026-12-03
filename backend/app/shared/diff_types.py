"""Shared diff schemas decoupled across workspace and artifacts domains."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel

DiffStatus = Literal["modified", "added", "deleted", "renamed", "untracked"]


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
    status: DiffStatus
    hunks: list[DiffHunk] = []
    preview_content: str | None = None
