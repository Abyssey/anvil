from __future__ import annotations

import contextlib
import posixpath
import re
import shutil
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path

from pydantic import ValidationError

from backend.app.domains.agent.artifacts import entities as e
from backend.app.domains.agent.artifacts.walkthrough_diff import build_default_walkthrough_plan
from backend.app.shared import errors as err
from backend.app.shared import fs

_KIND_META: dict[e.ArtifactKind, tuple[str, str]] = {
    e.ArtifactKind.IMPLEMENTATION_PLAN: ("implementation_plan.md", "Implementation Plan"),
    e.ArtifactKind.TASK: ("task.md", "Task Checklist"),
    e.ArtifactKind.WALKTHROUGH: ("walkthrough.md", "Walkthrough"),
}
_PROT_NAMES = frozenset(
    {
        "agents.md",
        "claude.md",
        "review.md",
        "test_architecture_boundaries.py",
        "architectureboundaries.test.ts",
    }
)
_PROT_PFX = (".github/workflows/", ".claude/hooks/", ".git/")
_VER_RE = re.compile(r"^v([1-9][0-9]*)\.md$")
_MAX_PLAN_VERSIONS = 20


def _is_protected(rel_posix: str) -> bool:
    norm = posixpath.normpath("/" + rel_posix.strip().replace("\\", "/")).lstrip("/").lower()
    if not norm or norm in {".", ".git", ".github", ".claude"}:
        return True
    return any(norm.startswith(p) for p in _PROT_PFX) or norm.rsplit("/", 1)[-1] in _PROT_NAMES


def _read_doc(path: Path, kind: e.ArtifactKind) -> e.ArtifactDoc | None:
    with contextlib.suppress(FileNotFoundError):
        if path.is_file():
            ts = datetime.fromtimestamp(path.stat().st_mtime, tz=UTC)
            return e.ArtifactDoc(
                kind=kind, title=_KIND_META[kind][1],
                content=path.read_text("utf-8", errors="replace"), updated_at=ts,
            )
    return None


def _strip_walkthrough_heading(section_md: str) -> str:
    lines = section_md.strip().splitlines()
    if lines and lines[0].strip().lower() == "# walkthrough":
        lines = lines[1:]
        while lines and not lines[0].strip():
            lines = lines[1:]
    return "\n".join(lines).strip()


class ArtifactStore:
    def __init__(self, artifacts_root: Path) -> None:
        self._root = artifacts_root.resolve()
        self._root.mkdir(parents=True, exist_ok=True)

    def _sdir(self, session_id: str, *, create: bool) -> Path:
        target = fs.safe_child_dir(self._root, session_id)
        if create:
            target.mkdir(parents=True, exist_ok=True)
        return target

    def session_dir(self, session_id: str) -> Path:
        return self._sdir(session_id, create=True)

    def _plan_versions_dir(self, session_id: str, *, create: bool) -> Path:
        vdir = self._sdir(session_id, create=create) / "versions" / "implementation_plan"
        if create:
            vdir.mkdir(parents=True, exist_ok=True)
        return vdir

    def _version_files(self, vdir: Path) -> list[tuple[int, Path]]:
        if not vdir.is_dir():
            return []
        found: list[tuple[int, Path]] = []
        for entry in vdir.iterdir():
            if entry.is_file() and (m := _VER_RE.fullmatch(entry.name)):
                found.append((int(m.group(1)), entry))
        return sorted(found, key=lambda pair: pair[0])

    def archive_plan_snapshot(self, session_id: str, previous_content: str) -> int | None:
        """Save *previous_content* as the next versioned snapshot if non-empty and not duplicate."""
        if not previous_content.strip():
            return None
        vdir = self._plan_versions_dir(session_id, create=True)
        existing = self._version_files(vdir)
        if existing and existing[-1][1].read_text("utf-8", errors="replace") == previous_content:
            return None
        next_ver = (existing[-1][0] + 1) if existing else 1
        fs.atomic_write(vdir / f"v{next_ver}.md", previous_content)
        excess = (len(existing) + 1) - _MAX_PLAN_VERSIONS
        for _, old_path in existing[: max(0, excess)]:
            old_path.unlink(missing_ok=True)
        return next_ver

    def archive_plan_version(self, session_id: str) -> int | None:
        """Archive `implementation_plan.md` if changed since the last snapshot."""
        fn = _KIND_META[e.ArtifactKind.IMPLEMENTATION_PLAN][0]
        plan_path = self._sdir(session_id, create=False) / fn
        if not plan_path.is_file():
            return None
        prev = plan_path.read_text("utf-8", errors="replace")
        return self.archive_plan_snapshot(session_id, prev)

    def list_plan_versions(self, session_id: str) -> list[e.ArtifactVersion]:
        vdir = self._plan_versions_dir(session_id, create=False)
        out: list[e.ArtifactVersion] = []
        for ver, path in self._version_files(vdir):
            with contextlib.suppress(OSError):
                ts = datetime.fromtimestamp(path.stat().st_mtime, tz=UTC)
                out.append(e.ArtifactVersion(
                    version=ver, content=path.read_text("utf-8", errors="replace"), created_at=ts,
                ))
        return out

    def write_artifact(self, session_id: str, kind: e.ArtifactKind, content: str) -> e.ArtifactDoc:
        fn, title = _KIND_META[kind]
        path = self._sdir(session_id, create=True) / fn
        if kind == e.ArtifactKind.IMPLEMENTATION_PLAN and path.is_file():
            prev = path.read_text("utf-8", errors="replace")
            if prev != content:
                self.archive_plan_snapshot(session_id, prev)
        fs.atomic_write(path, content)
        ts = datetime.fromtimestamp(path.stat().st_mtime, tz=UTC)
        return e.ArtifactDoc(kind=kind, title=title, content=content, updated_at=ts)

    def append_walkthrough_section(self, session_id: str, section_md: str) -> e.ArtifactDoc:
        """Append *section_md* as a turn section to session `walkthrough.md`."""
        body = _strip_walkthrough_heading(section_md) or "워크스페이스 변경 사항이 반영되었습니다."
        fn = _KIND_META[e.ArtifactKind.WALKTHROUGH][0]
        path = self._sdir(session_id, create=False) / fn
        if path.is_file() and (prev := path.read_text("utf-8", errors="replace").strip()):
            merged = f"{prev}\n\n---\n\n{body}\n"
        else:
            merged = f"# Walkthrough\n\n{body}\n"
        return self.write_artifact(session_id, e.ArtifactKind.WALKTHROUGH, merged)

    def get_artifact(self, session_id: str, kind: e.ArtifactKind) -> e.ArtifactDoc:
        path = self._sdir(session_id, create=False) / _KIND_META[kind][0]
        if (doc := _read_doc(path, kind)) is None:
            raise err.ArtifactNotFoundError(kind.value)
        return doc

    def list_artifacts(self, session_id: str) -> list[e.ArtifactDoc]:
        if not (sdir := self._sdir(session_id, create=False)).is_dir():
            return []
        return [d for k, (fn, _) in _KIND_META.items() if (d := _read_doc(sdir / fn, k))]

    def snapshot_mtimes(self, session_id: str) -> dict[e.ArtifactKind, float]:
        out: dict[e.ArtifactKind, float] = {}
        if (sdir := self._sdir(session_id, create=False)).is_dir():
            for k, (fn, _) in _KIND_META.items():
                with contextlib.suppress(FileNotFoundError):
                    if (p := sdir / fn).is_file():
                        out[k] = p.stat().st_mtime_ns
        return out

    def save_walkthrough_plan(self, session_id: str, plan: e.WalkthroughPlan) -> None:
        path = self._sdir(session_id, create=True) / "walkthrough_plan.json"
        fs.atomic_write(path, plan.model_dump_json(indent=2))

    def get_walkthrough_plan(self, session_id: str) -> e.WalkthroughPlan | None:
        path = self._sdir(session_id, create=False) / "walkthrough_plan.json"
        with contextlib.suppress(FileNotFoundError, IsADirectoryError, ValidationError, ValueError):
            return e.WalkthroughPlan.model_validate_json(path.read_text("utf-8"))
        return None

    def sync_walkthrough(
        self, session_id: str, file_diffs: Sequence[e.FileDiff], *, git_head: str = ""
    ) -> None:
        if not file_diffs:
            (self._sdir(session_id, create=False) / "walkthrough_plan.json").unlink(missing_ok=True)
            return
        p = build_default_walkthrough_plan(file_diffs, git_head=git_head)
        chunks = [
            e.WalkthroughChunk(
                id=c.id, title=c.title, explanation=c.explanation,
                file_hunks=[e.FileHunks(path=fp, hunks=hs) for fp, hs in c.file_hunks.items()],
            )
            for c in p.chunks
        ]
        plan = e.WalkthroughPlan(git_head=p.git_head, chunks=chunks, other_files=p.other_files)
        self.save_walkthrough_plan(session_id, plan)

    def delete_session_artifacts(self, session_id: str) -> None:
        if (target := self._sdir(session_id, create=False)).is_dir():
            shutil.rmtree(target, ignore_errors=True)

    def prune_orphaned_sessions(
        self, valid_session_ids: set[str], *, active_session_ids: set[str] | None = None
    ) -> int:
        if not self._root.is_dir():
            return 0
        protected = valid_session_ids | (active_session_ids or set())
        removed = 0
        for entry in list(self._root.iterdir()):
            if not entry.is_dir() or entry.is_symlink() or entry.name in protected:
                continue
            shutil.rmtree(entry, ignore_errors=True)
            removed += 1
        return removed

    def save_to_workspace(
        self, session_id: str, kind: e.ArtifactKind, *, workspace_path: str, relative_path: str
    ) -> Path:
        doc = self.get_artifact(session_id, kind)
        if not (root := Path(workspace_path).expanduser().resolve()).is_dir():
            raise err.InvalidWorkspaceError(workspace_path)
        clean_rel = relative_path.strip().replace("\\", "/").lstrip("/")
        if not clean_rel or ".." in Path(clean_rel).parts:
            raise err.PathEscapeError(relative_path)
        if not clean_rel.lower().endswith(".md"):
            raise err.DomainError("Export path must end with '.md'.", 400, "INVALID_ARTIFACT_PATH")
        cur = lexical = root / clean_rel
        while cur != root and root in cur.parents:
            if cur.is_symlink():
                raise err.PathEscapeError(relative_path)
            cur = cur.parent
        if not (target := lexical.resolve()).is_relative_to(root):
            raise err.PathEscapeError(relative_path)
        rel_posix = target.relative_to(root).as_posix()
        if target == root or target.is_dir():
            raise err.DomainError("Export path must be Markdown.", 400, "INVALID_ARTIFACT_PATH")
        if not rel_posix.lower().endswith(".md") or _is_protected(rel_posix):
            raise err.DomainError("Protected path.", 403, "GOVERNANCE_PATH_PROTECTED")
        fs.atomic_write(target, doc.content)
        return target

    @staticmethod
    def render_todos_markdown(todos: list[dict[str, object]]) -> str:
        pfx = {"completed": "- [x]", "in_progress": "- [ ] **(In Progress)**"}
        items = [
            f"{pfx.get(str(t.get('status') or 'pending').lower(), '- [ ]')} "
            f"{str(t.get('content') or '').strip()}"
            for t in todos
        ]
        return "\n".join(["# Tasks", "", *items]).rstrip() + "\n"
