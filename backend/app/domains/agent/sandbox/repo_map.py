"""Lightweight cached repository layout maps for system prompt injection."""

from __future__ import annotations

import threading
from collections import OrderedDict
from contextlib import suppress
from pathlib import Path

from backend.app.domains.agent.sandbox.workspace_search import IGNORED_SEARCH_DIRS

_REPO_MAP_KEEP_DOTNAMES = frozenset({"AGENTS.md", "CLAUDE.md", ".env.example"})
_REPO_MAP_CACHE: OrderedDict[tuple[str, int], str] = OrderedDict()
_REPO_MAP_LOCK = threading.Lock()
_REPO_MAP_CACHE_MAX = 32


def _should_skip_dot_entry(name: str) -> bool:
    return name.startswith(".") and name not in _REPO_MAP_KEEP_DOTNAMES


def build_compact_repo_map(
    workspace_path: Path, *, max_entries: int = 60, max_chars: int = 2400
) -> str:
    """Return a cached compact 2-level directory map excluding noisy dependency trees."""
    try:
        ws = workspace_path.expanduser().resolve()
        if not ws.is_dir():
            return ""
        mtime_ns = ws.stat().st_mtime_ns
    except OSError:
        return ""

    key = (str(ws), mtime_ns)
    with _REPO_MAP_LOCK:
        if (cached := _REPO_MAP_CACHE.get(key)) is not None:
            _REPO_MAP_CACHE.move_to_end(key)
            return cached

    lines: list[str] = []
    entries_added = 0
    try:
        top_items = sorted(ws.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
    except OSError:
        return ""

    for entry in top_items:
        if entries_added >= max_entries:
            lines.append("... (more top-level entries omitted)")
            break
        name = entry.name
        if name in IGNORED_SEARCH_DIRS or _should_skip_dot_entry(name) or entry.is_symlink():
            continue
        entries_added += 1
        with suppress(OSError):
            if not entry.is_dir():
                lines.append(name)
                continue
            children = sorted(entry.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
            sub_parts: list[str] = []
            for child in children:
                cname = child.name
                if cname in IGNORED_SEARCH_DIRS or _should_skip_dot_entry(cname):
                    continue
                if child.is_symlink():
                    continue
                sub_parts.append(f"{cname}/" if child.is_dir() else cname)
                if len(sub_parts) >= 8:
                    break
            if len(sub_parts) == 8 and len(children) > 8:
                sub_parts.append("...")
            summary = f" ({', '.join(sub_parts)})" if sub_parts else ""
            lines.append(f"{name}/{summary}")

    if not lines:
        rendered = ""
    else:
        body = "\n".join(lines)
        if len(body) > max_chars:
            body = body[: max_chars - 16].rstrip() + "\n... (truncated)"
        rendered = (
            "<workspace_layout>\n"
            f"{body}\n"
            "</workspace_layout>"
        )

    with _REPO_MAP_LOCK:
        _REPO_MAP_CACHE[key] = rendered
        _REPO_MAP_CACHE.move_to_end(key)
        while len(_REPO_MAP_CACHE) > _REPO_MAP_CACHE_MAX:
            _REPO_MAP_CACHE.popitem(last=False)
    return rendered
