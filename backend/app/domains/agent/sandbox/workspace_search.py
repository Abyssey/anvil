"""Pruned workspace glob/grep backends and lightweight cached repository layout maps."""

from __future__ import annotations

import logging
from datetime import datetime
from pathlib import Path

from deepagents.backends import FilesystemBackend, LocalShellBackend
from deepagents.backends.filesystem import DEFAULT_GREP_TIMEOUT
from deepagents.backends.protocol import FileInfo, GlobResult, GrepResult
from deepagents.backends.utils import InvalidGlobPatternError, compile_grep_include_glob

from backend.app.domains.agent.sandbox.search_kernel import (
    glob_workspace_files,
    grep_workspace_files,
)

logger = logging.getLogger(__name__)

IGNORED_SEARCH_DIRS: frozenset[str] = frozenset({
    ".git",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".svelte-kit",
    "coverage",
    ".data",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    "target",
    ".tox",
})
DEFAULT_GREP_MAX_COUNT = 250
DEFAULT_SEARCH_MAX_FILES = 50_000


class _PrunedWorkspaceMixin:
    """Mixin pruning noisy dependency/build trees from FilesystemBackend glob and grep."""

    cwd: Path
    virtual_mode: bool
    max_file_size_bytes: int

    def glob(self, pattern: str, path: str | None = None) -> GlobResult:
        try:
            compile_grep_include_glob(pattern)
        except InvalidGlobPatternError as exc:
            return GlobResult(error=str(exc), matches=None)

        try:
            search_path = (
                self.cwd if path is None or path == "/" else self._resolve_path(path)  # type: ignore[attr-defined]
            )
            if not search_path.exists() or not search_path.is_dir():
                return GlobResult(matches=[])
        except (OSError, RuntimeError) as exc:
            display_path = path if path is not None else "<default>"
            return GlobResult(error=f"Error globbing path '{display_path}': {exc}", matches=[])

        try:
            out = glob_workspace_files(
                str(search_path),
                str(self.cwd),
                pattern,
                sorted(IGNORED_SEARCH_DIRS),
                bool(self.virtual_mode),
                DEFAULT_SEARCH_MAX_FILES,
            )
        except (OSError, RuntimeError, ValueError) as exc:
            display_path = path if path is not None else "<default>"
            msg = f"Glob of '{display_path}' aborted partway: {exc}"
            logger.warning("%s", msg, exc_info=True)
            return GlobResult(error=msg, matches=[])

        truncated = bool(out.get("truncated", False))
        results: list[FileInfo] = []
        raw_entries = out.get("entries")
        if isinstance(raw_entries, list):
            for entry in raw_entries:
                if not isinstance(entry, dict):
                    continue
                size = int(entry.get("size", -1))
                mtime_us = int(entry.get("mtime_us", 0))
                if size >= 0:
                    results.append({
                        "path": str(entry["path"]),
                        "is_dir": False,
                        "size": size,
                        "modified_at": datetime.fromtimestamp(mtime_us / 1_000_000).isoformat(),
                    })
                else:
                    results.append({"path": str(entry["path"]), "is_dir": False})

        return GlobResult(
            matches=results,
            truncated=truncated,
            truncation_reason="budget" if truncated else None,
        )

    def grep(
        self,
        pattern: str,
        path: str | None = None,
        glob: str | None = None,
        *,
        max_count: int | None = None,
        context_lines: int = 0,
    ) -> GrepResult:
        effective_max = DEFAULT_GREP_MAX_COUNT if max_count is None else max_count
        return super().grep(  # type: ignore[misc]
            pattern,
            path=path,
            glob=glob,
            max_count=effective_max,
            context_lines=context_lines,
        )

    def _ripgrep_search(
        self,
        pattern: str,
        base_full: Path,
        include_glob: str | None,
        max_count: int | None = None,
    ) -> tuple[dict[str, list[tuple[int, str]]] | None, bool]:
        raw_results, truncated = super()._ripgrep_search(  # type: ignore[misc]
            pattern, base_full, include_glob, max_count
        )
        if raw_results is None:
            return None, truncated
        base_ignored = {p for p in base_full.parts if p in IGNORED_SEARCH_DIRS}
        filtered: dict[str, list[tuple[int, str]]] = {}
        for fpath, hits in raw_results.items():
            parts = set(Path(fpath.lstrip("/")).parts)
            if (parts - base_ignored) & IGNORED_SEARCH_DIRS:
                continue
            filtered[fpath] = hits
        return filtered, truncated

    def _python_search(
        self,
        pattern: str,
        base_full: Path,
        include_glob: str | None,
        *,
        max_count: int | None = None,
        timeout: int = DEFAULT_GREP_TIMEOUT,
    ) -> tuple[dict[str, list[tuple[int, str]]], bool, str | None]:
        _ = timeout
        if include_glob:
            compile_grep_include_glob(include_glob)
        try:
            out = grep_workspace_files(
                str(base_full),
                str(self.cwd),
                pattern,
                include_glob,
                sorted(IGNORED_SEARCH_DIRS),
                int(self.max_file_size_bytes),
                -1 if max_count is None else int(max_count),
                bool(self.virtual_mode),
                DEFAULT_SEARCH_MAX_FILES,
            )
        except (OSError, RuntimeError, ValueError) as exc:
            disp = self._display_path(base_full)  # type: ignore[attr-defined]
            detail = exc.strerror if isinstance(exc, OSError) else str(exc)
            msg = f"Grep of '{disp}' aborted: {type(exc).__name__}: {detail}"
            return {}, False, msg

        results: dict[str, list[tuple[int, str]]] = {}
        raw_matches = out.get("matches")
        if isinstance(raw_matches, list):
            for row in raw_matches:
                if isinstance(row, list) and len(row) >= 3:
                    results.setdefault(str(row[0]), []).append((int(row[1]), str(row[2])))
        raw_errors = out.get("file_errors")
        file_errors = [str(e) for e in raw_errors] if isinstance(raw_errors, list) else []
        err_msg = (
            "One or more files could not be fully searched:\n" + "\n".join(file_errors)
            if file_errors
            else None
        )
        return results, bool(out.get("truncated", False)), err_msg


class PrunedFilesystemBackend(_PrunedWorkspaceMixin, FilesystemBackend):
    """FilesystemBackend skipping node_modules/.venv/.git/dist trees on glob & grep."""


class PrunedLocalShellSandbox(_PrunedWorkspaceMixin, LocalShellBackend):
    """LocalShellBackend skipping node_modules/.venv/.git/dist trees on glob & grep."""
