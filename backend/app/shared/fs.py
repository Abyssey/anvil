"""Filesystem confinement and atomic write helpers shared across domains."""

from __future__ import annotations

import os
import posixpath
import uuid
from pathlib import Path, PurePosixPath

from backend.app.shared.errors import PathEscapeError


def validate_safe_id(raw_id: str) -> str:
    """Validate that an identifier is non-empty and free of path separators."""
    clean = raw_id.strip()
    if not clean or any(c in clean for c in ("/", "\\", "\x00")) or clean in {".", ".."}:
        raise PathEscapeError(raw_id)
    return clean


def safe_child_dir(root: Path, child_id: str) -> Path:
    """Resolve an immediate child directory confined strictly under *root*."""
    safe = validate_safe_id(child_id)
    resolved_root = root.resolve()
    target = (resolved_root / safe).resolve()
    if not target.is_relative_to(resolved_root) or target == resolved_root:
        raise PathEscapeError(child_id)
    return target


def resolve_confined(root: Path, rel_path: str, *, reject_root: bool = False) -> Path:
    """Resolve *rel_path* within *root*, rejecting symlink/dotdot escapes."""
    clean = rel_path.strip().lstrip("/")
    if reject_root and not clean:
        raise PathEscapeError(rel_path)
    resolved_root = root.resolve()
    target = (resolved_root / clean).resolve()
    if not target.is_relative_to(resolved_root) or (reject_root and target == resolved_root):
        raise PathEscapeError(rel_path)
    return target


def resolve_lexical_confined(root: Path, rel_path: str) -> tuple[Path, str]:
    """Confine lexical target path (preserving final symlink name) under *root*."""
    clean = rel_path.strip().replace("\\", "/").lstrip("/")
    if not clean or ".." in Path(clean).parts:
        raise PathEscapeError(rel_path)
    resolved_root = root.resolve()
    lexical = resolved_root / clean
    parent = lexical.parent.resolve()
    final = parent / lexical.name
    if not parent.is_relative_to(resolved_root) or final == resolved_root:
        raise PathEscapeError(rel_path)
    return final, final.relative_to(resolved_root).as_posix()


def has_dotdot(path: str) -> bool:
    """Return True if POSIX-normalized *path* contains parent traversal segments."""
    return ".." in PurePosixPath(path.strip().replace("\\", "/")).parts


def normalize_virtual_path(path: str) -> str:
    """Normalize a virtual mount path into canonical leading-slash POSIX form."""
    raw = path.strip().replace("\\", "/")
    if has_dotdot(raw):
        return raw
    norm = posixpath.normpath("/" + raw.lstrip("/"))
    return "/" if norm in {"", ".", "//"} else "/" + norm.lstrip("/")


def has_virtual_prefix(path: str, prefix: str) -> bool:
    """Return True when normalized *path* resides inside virtual mount *prefix*."""
    if has_dotdot(path):
        return False
    clean, target = normalize_virtual_path(path), "/" + prefix.strip("/")
    return clean == target or clean.startswith(target + "/")


CANONICAL_ARTIFACT_PATHS: frozenset[str] = frozenset({
    "/artifacts/implementation_plan.md",
    "/artifacts/task.md",
    "/artifacts/walkthrough.md",
})
FRAMEWORK_ARTIFACT_OFFLOAD_PREFIXES: tuple[str, ...] = (
    "/artifacts/large_tool_results/",
    "/artifacts/conversation_history/",
    "/artifacts/blobs/",
)


def is_framework_artifact_offload(path: str) -> bool:
    """Return True only for internal DeepAgents tool/history offload files under /artifacts/."""
    if has_dotdot(path):
        return False
    norm = normalize_virtual_path(path)
    return norm.startswith(FRAMEWORK_ARTIFACT_OFFLOAD_PREFIXES)


def is_non_workspace_virtual_path(path: str) -> bool:
    """Return True for virtual mounts (/artifacts, /memories, /skills) outside workspace."""
    return any(has_virtual_prefix(path, p) for p in ("artifacts", "memories", "skills"))


def atomic_write(path: Path, data: bytes | str, *, mode: int | None = None) -> None:
    """Atomically write bytes or UTF-8 text to *path* via temp file replacement."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.parent / f".{path.name}.{uuid.uuid4().hex[:8]}.tmp"
    payload = data.encode("utf-8") if isinstance(data, str) else data
    try:
        tmp.write_bytes(payload)
        if isinstance(mode, int) and mode > 0:
            os.chmod(tmp, mode)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
