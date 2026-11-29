"""Isolated per-session ArtifactStore and safe workspace export."""

from __future__ import annotations

import os
import posixpath
import shutil
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path

from pydantic import ValidationError

from backend.app.domains.artifacts.entities import (
    ArtifactDoc,
    ArtifactKind,
    FileDiff,
    FileHunks,
    WalkthroughChunk,
    WalkthroughPlan,
)
from backend.app.domains.artifacts.walkthrough_diff import (
    ParsedFileDiff,
    ParsedHunk,
    build_default_walkthrough_plan,
)
from backend.app.shared.errors import (
    ArtifactNotFoundError,
    DomainError,
    InvalidWorkspaceError,
    PathEscapeError,
)

_KIND_TO_FILENAME: dict[ArtifactKind, tuple[str, str]] = {
    ArtifactKind.IMPLEMENTATION_PLAN: ("implementation_plan.md", "Implementation Plan"),
    ArtifactKind.TASK: ("task.md", "Task Checklist"),
    ArtifactKind.WALKTHROUGH: ("walkthrough.md", "Walkthrough"),
}

_PROTECTED_GOVERNANCE_NAMES: frozenset[str] = frozenset(
    {"agents.md", "claude.md", "review.md", "test_architecture_boundaries.py"}
)
_PROTECTED_GOVERNANCE_PREFIXES: tuple[str, ...] = (
    ".github/workflows/",
    ".claude/hooks/",
    ".git/",
)


def _is_protected_export_path(rel_posix: str) -> bool:
    norm = posixpath.normpath("/" + rel_posix.strip().replace("\\", "/")).lstrip("/").lower()
    if not norm or norm in {".", ".git", ".github", ".claude"}:
        return True
    if any(norm.startswith(prefix) for prefix in _PROTECTED_GOVERNANCE_PREFIXES):
        return True
    basename = norm.rsplit("/", 1)[-1]
    return basename in _PROTECTED_GOVERNANCE_NAMES


def _atomic_write_text(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.parent / f".{path.name}.{uuid.uuid4().hex[:8]}.tmp"
    try:
        tmp_path.write_text(content, encoding="utf-8")
        os.replace(tmp_path, path)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)


class ArtifactStore:
    """Manages isolated per-session artifacts outside the target repository."""

    def __init__(self, artifacts_root: Path) -> None:
        self._root = artifacts_root.resolve()
        self._root.mkdir(parents=True, exist_ok=True)

    def _resolve_session_dir(self, session_id: str, *, create: bool) -> Path:
        raw = session_id.strip()
        if not raw or "/" in raw or "\\" in raw or "\x00" in raw or raw in {".", ".."}:
            raise PathEscapeError(session_id)
        target = (self._root / raw).resolve()
        try:
            target.relative_to(self._root)
        except ValueError as exc:
            raise PathEscapeError(session_id) from exc
        if target == self._root:
            raise PathEscapeError(session_id)
        if create:
            target.mkdir(parents=True, exist_ok=True)
        return target

    def session_dir(self, session_id: str) -> Path:
        return self._resolve_session_dir(session_id, create=True)

    def write_artifact(self, session_id: str, kind: ArtifactKind, content: str) -> ArtifactDoc:
        filename, title = _KIND_TO_FILENAME[kind]
        path = self._resolve_session_dir(session_id, create=True) / filename
        _atomic_write_text(path, content)
        stat = path.stat()
        return ArtifactDoc(
            kind=kind,
            title=title,
            content=content,
            updated_at=datetime.fromtimestamp(stat.st_mtime, tz=UTC),
        )

    def get_artifact(self, session_id: str, kind: ArtifactKind) -> ArtifactDoc:
        filename, title = _KIND_TO_FILENAME[kind]
        path = self._resolve_session_dir(session_id, create=False) / filename
        try:
            if not path.is_file():
                raise ArtifactNotFoundError(kind.value)
            stat = path.stat()
            content = path.read_text(encoding="utf-8", errors="replace")
        except FileNotFoundError as exc:
            raise ArtifactNotFoundError(kind.value) from exc
        return ArtifactDoc(
            kind=kind,
            title=title,
            content=content,
            updated_at=datetime.fromtimestamp(stat.st_mtime, tz=UTC),
        )

    def list_artifacts(self, session_id: str) -> list[ArtifactDoc]:
        sdir = self._resolve_session_dir(session_id, create=False)
        if not sdir.is_dir():
            return []
        docs: list[ArtifactDoc] = []
        for kind, (filename, title) in _KIND_TO_FILENAME.items():
            path = sdir / filename
            try:
                if path.is_file():
                    stat = path.stat()
                    docs.append(
                        ArtifactDoc(
                            kind=kind,
                            title=title,
                            content=path.read_text(encoding="utf-8", errors="replace"),
                            updated_at=datetime.fromtimestamp(stat.st_mtime, tz=UTC),
                        )
                    )
            except FileNotFoundError:
                continue
        return docs

    def snapshot_mtimes(self, session_id: str) -> dict[ArtifactKind, float]:
        sdir = self._resolve_session_dir(session_id, create=False)
        if not sdir.is_dir():
            return {}
        mtimes: dict[ArtifactKind, float] = {}
        for kind, (filename, _) in _KIND_TO_FILENAME.items():
            path = sdir / filename
            try:
                if path.is_file():
                    mtimes[kind] = path.stat().st_mtime_ns
            except FileNotFoundError:
                continue
        return mtimes

    def save_walkthrough_plan(self, session_id: str, plan: WalkthroughPlan) -> None:
        path = self._resolve_session_dir(session_id, create=True) / "walkthrough_plan.json"
        _atomic_write_text(path, plan.model_dump_json(indent=2))

    def get_walkthrough_plan(self, session_id: str) -> WalkthroughPlan | None:
        path = self._resolve_session_dir(session_id, create=False) / "walkthrough_plan.json"
        try:
            if not path.is_file():
                return None
            return WalkthroughPlan.model_validate_json(path.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValidationError, ValueError):
            return None

    def build_and_save_walkthrough_plan(
        self,
        session_id: str,
        file_diffs: Sequence[FileDiff],
        *,
        git_head: str = "",
    ) -> WalkthroughPlan:
        parsed_diffs = [
            ParsedFileDiff(
                path=f.path,
                status=f.status,
                hunks=[
                    ParsedHunk(
                        path=h.path,
                        name=h.name,
                        old_start=h.old_start,
                        old_count=h.old_count,
                        new_start=h.new_start,
                        new_count=h.new_count,
                        header=h.header,
                        lines=tuple(h.lines),
                    )
                    for h in f.hunks
                ],
            )
            for f in file_diffs
        ]
        parsed = build_default_walkthrough_plan(parsed_diffs, git_head=git_head)
        plan = WalkthroughPlan(
            git_head=parsed.git_head,
            chunks=[
                WalkthroughChunk(
                    id=c.id,
                    title=c.title,
                    explanation=c.explanation,
                    file_hunks=[
                        FileHunks(path=path, hunks=hunks) for path, hunks in c.file_hunks.items()
                    ],
                )
                for c in parsed.chunks
            ],
            other_files=parsed.other_files,
        )
        self.save_walkthrough_plan(session_id, plan)
        return plan

    def clear_walkthrough_plan(self, session_id: str) -> None:
        path = self._resolve_session_dir(session_id, create=False) / "walkthrough_plan.json"
        path.unlink(missing_ok=True)

    def delete_session_artifacts(self, session_id: str) -> None:
        target = self._resolve_session_dir(session_id, create=False)
        if target.is_dir():
            shutil.rmtree(target, ignore_errors=True)

    def save_to_workspace(
        self,
        session_id: str,
        kind: ArtifactKind,
        *,
        workspace_path: str,
        relative_path: str,
    ) -> Path:
        doc = self.get_artifact(session_id, kind)
        root = Path(workspace_path).expanduser().resolve()
        if not root.exists() or not root.is_dir():
            raise InvalidWorkspaceError(workspace_path)
        clean_rel = relative_path.strip().replace("\\", "/").lstrip("/")
        if not clean_rel or ".." in Path(clean_rel).parts:
            raise PathEscapeError(relative_path)
        if not clean_rel.lower().endswith(".md"):
            raise DomainError(
                "Artifact export path must end with '.md'.",
                status_code=400,
                code="INVALID_ARTIFACT_PATH",
            )
        lexical_target = root / clean_rel
        # Refuse symlink traversal at leaf or intermediate workspace directories
        cur = lexical_target
        while cur != root and root in cur.parents:
            if cur.is_symlink():
                raise PathEscapeError(relative_path)
            cur = cur.parent

        target = lexical_target.resolve()
        try:
            rel_posix = target.relative_to(root).as_posix()
        except ValueError as exc:
            raise PathEscapeError(relative_path) from exc

        if target == root or target.is_dir():
            raise DomainError(
                "Artifact export path must point to a Markdown file, not a directory.",
                status_code=400,
                code="INVALID_ARTIFACT_PATH",
            )
        if not rel_posix.lower().endswith(".md") or _is_protected_export_path(rel_posix):
            raise DomainError(
                f"Overwriting governance or protected path '{rel_posix}' is forbidden.",
                status_code=403,
                code="GOVERNANCE_PATH_PROTECTED",
            )
        _atomic_write_text(target, doc.content)
        return target

    @staticmethod
    def render_todos_markdown(todos: list[dict[str, object]]) -> str:
        lines = ["# Tasks", ""]
        for item in todos:
            content = str(item.get("content") or "").strip()
            status = str(item.get("status") or "pending").lower()
            if status == "completed":
                lines.append(f"- [x] {content}")
            elif status == "in_progress":
                lines.append(f"- [ ] **(In Progress)** {content}")
            else:
                lines.append(f"- [ ] {content}")
        return "\n".join(lines).rstrip() + "\n"
