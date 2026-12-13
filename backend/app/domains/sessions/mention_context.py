"""Workspace-confined context injection for `@` mentioned files and directories."""

from __future__ import annotations

from collections.abc import Sequence
from contextlib import suppress
from pathlib import Path

from backend.app.shared import errors as err
from backend.app.shared import fs

_SINGLE_FILE_FULL_LIMIT = 20_000
_TOTAL_CONTEXT_BUDGET = 60_000
_PREVIEW_LINES = 60
_PREVIEW_CHAR_CAP = 6_000
_MAX_MENTIONS = 12
_MAX_DIR_ENTRIES = 40
_IGNORED_ENTRIES = frozenset({
    ".git",
    "node_modules",
    ".venv",
    "__pycache__",
    "dist",
    ".data",
    ".pytest_cache",
})


def _escape_attr(value: str) -> str:
    return value.replace('"', "'")


def build_mention_context(
    workspace_path: Path, mentioned_paths: Sequence[str]
) -> tuple[list[str], str]:
    """Resolve safe workspace `@` paths and render size-bounded prompt reference context."""
    root = workspace_path.expanduser().resolve()
    if not root.is_dir():
        return [], ""

    unique_raw: list[str] = []
    seen: set[str] = set()
    for raw in mentioned_paths:
        clean = raw.strip().lstrip("/").rstrip("/") if isinstance(raw, str) else ""
        if clean and clean not in seen:
            seen.add(clean)
            unique_raw.append(clean)
        if len(unique_raw) >= _MAX_MENTIONS:
            break

    accepted: list[str] = []
    blocks: list[str] = []
    used_bytes = 0

    for rel in unique_raw:
        try:
            target = fs.resolve_confined(root, rel, reject_root=True)
        except err.PathEscapeError:
            continue
        if target.is_symlink() or not target.exists():
            continue
        norm = target.relative_to(root).as_posix()

        if target.is_dir():
            accepted.append(norm)
            dir_block = _render_dir_block(target, norm)
            blocks.append(dir_block)
            used_bytes += len(dir_block.encode("utf-8"))
            continue

        if not target.is_file():
            continue
        file_block, consumed = _render_file_block(
            target, norm, remaining_budget=max(0, _TOTAL_CONTEXT_BUDGET - used_bytes)
        )
        if file_block is not None:
            accepted.append(norm)
            blocks.append(file_block)
            used_bytes += consumed

    if not blocks:
        return accepted, ""
    wrapped = "\n\n".join([
        "<referenced_workspace_context>",
        *blocks,
        "</referenced_workspace_context>",
    ])
    return accepted, wrapped


def _render_dir_block(target: Path, norm: str) -> str:
    entries: list[str] = []
    with suppress(OSError):
        children = sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
        for child in children:
            if child.name in _IGNORED_ENTRIES or child.is_symlink():
                continue
            entries.append(f"{child.name}/" if child.is_dir() else child.name)
            if len(entries) >= _MAX_DIR_ENTRIES:
                entries.append("... (truncated)")
                break
    listing = "\n".join(entries) if entries else "(empty directory)"
    return f'<referenced_dir path="{_escape_attr(norm)}">\n{listing}\n</referenced_dir>'


def _render_file_block(target: Path, norm: str, *, remaining_budget: int) -> tuple[str | None, int]:
    try:
        size = target.stat().st_size
        with target.open("rb") as fh:
            head = fh.read(8192)
    except OSError:
        return None, 0

    if b"\x00" in head:
        tag = f'<referenced_file path="{_escape_attr(norm)}" mode="binary" size_bytes="{size}" />'
        return tag, len(tag.encode("utf-8"))

    if size <= _SINGLE_FILE_FULL_LIMIT and size <= remaining_budget:
        try:
            text = target.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return None, 0
        attr_path = _escape_attr(norm)
        block = f'<referenced_file path="{attr_path}" mode="full">\n{text}\n</referenced_file>'
        return block, len(block.encode("utf-8"))

    try:
        preview_lines: list[str] = []
        total_lines = 0
        with target.open("r", encoding="utf-8", errors="replace") as fh:
            for idx, line in enumerate(fh, start=1):
                total_lines = idx
                if idx <= _PREVIEW_LINES:
                    preview_lines.append(line.rstrip("\r\n"))
        preview_text = "\n".join(preview_lines)
        if len(preview_text) > _PREVIEW_CHAR_CAP:
            preview_text = preview_text[:_PREVIEW_CHAR_CAP]
        body = (
            f"{preview_text}\n[truncated — use read_file with offset/limit for full content]"
        )
        block = (
            f'<referenced_file path="{_escape_attr(norm)}" mode="preview" '
            f'size_bytes="{size}" total_lines="{total_lines}">\n{body}\n</referenced_file>'
        )
        return block, len(block.encode("utf-8"))
    except OSError:
        return None, 0
