"""Pruned workspace glob/grep backends and lightweight cached repository layout maps."""

from __future__ import annotations

import logging
import os
import time
from collections.abc import Iterator
from datetime import datetime
from pathlib import Path

from deepagents.backends import FilesystemBackend, LocalShellBackend
from deepagents.backends.filesystem import _DEFAULT_GLOB_TIMEOUT, DEFAULT_GREP_TIMEOUT
from deepagents.backends.protocol import FileInfo, GlobResult, GrepResult
from deepagents.backends.utils import InvalidGlobPatternError, compile_grep_include_glob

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


def _iter_pruned_files(search_path: Path) -> Iterator[Path]:
    """Walk *search_path* without descending into ignored directories or symlinks."""
    for dirpath, dirnames, filenames in os.walk(search_path, followlinks=False):
        dirnames[:] = sorted(
            d
            for d in dirnames
            if d not in IGNORED_SEARCH_DIRS and not os.path.islink(os.path.join(dirpath, d))
        )
        root_dir = Path(dirpath)
        for fname in sorted(filenames):
            yield root_dir / fname


class _PrunedWorkspaceMixin:
    """Mixin pruning noisy dependency/build trees from FilesystemBackend glob and grep."""

    cwd: Path
    virtual_mode: bool
    max_file_size_bytes: int

    def glob(self, pattern: str, path: str | None = None) -> GlobResult:
        try:
            matches_pattern = compile_grep_include_glob(pattern)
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

        deadline = time.monotonic() + _DEFAULT_GLOB_TIMEOUT
        truncated = False
        results: list[FileInfo] = []
        try:
            for matched_path in _iter_pruned_files(search_path):
                if time.monotonic() > deadline:
                    logger.warning(
                        "Glob of '%s' timed out after %ss with %d match(es)",
                        path if path is not None else "<default>",
                        _DEFAULT_GLOB_TIMEOUT,
                        len(results),
                    )
                    truncated = True
                    break
                try:
                    rel_path = matched_path.relative_to(search_path).as_posix()
                except ValueError:
                    continue
                if not matches_pattern(rel_path):
                    continue
                try:
                    if not matched_path.is_file():
                        continue
                except (PermissionError, OSError, RuntimeError):
                    continue
                if self.virtual_mode:
                    try:
                        matched_path.resolve().relative_to(self.cwd)
                        virt = self._to_virtual_path(matched_path)  # type: ignore[attr-defined]
                    except (OSError, RuntimeError, ValueError):
                        continue
                    out_path = virt
                else:
                    out_path = str(matched_path)
                try:
                    st = matched_path.stat()
                    results.append({
                        "path": out_path,
                        "is_dir": False,
                        "size": int(st.st_size),
                        "modified_at": datetime.fromtimestamp(st.st_mtime).isoformat(),
                    })
                except OSError:
                    results.append({"path": out_path, "is_dir": False})
        except (OSError, RuntimeError, ValueError) as exc:
            display_path = path if path is not None else "<default>"
            msg = f"Glob of '{display_path}' aborted partway: {exc}"
            logger.warning("%s", msg, exc_info=True)
            results.sort(key=lambda x: x.get("path", ""))
            return GlobResult(error=msg, matches=results)

        results.sort(key=lambda x: x.get("path", ""))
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
        deadline = time.monotonic() + timeout
        glob_matcher = compile_grep_include_glob(include_glob) if include_glob else None
        total = 0
        results: dict[str, list[tuple[int, str]]] = {}
        file_errors: list[str] = []
        root = base_full if base_full.is_dir() else base_full.parent

        def _err_msg() -> str | None:
            return (
                "One or more files could not be fully searched:\n" + "\n".join(file_errors)
                if file_errors
                else None
            )

        def _safe_detail(exc: Exception) -> str:
            if isinstance(exc, OSError):
                detail = exc.strerror
            else:
                detail = getattr(exc, "reason", None)
                if detail is None and not self.virtual_mode:
                    detail = str(exc)
            return f"{type(exc).__name__}: {detail}" if detail else type(exc).__name__

        try:
            files = _iter_pruned_files(root) if base_full == root else (base_full,)
            for fp in files:
                if time.monotonic() > deadline:
                    logger.warning("Grep of '%s' timed out after %ss", base_full, timeout)
                    return results, True, None
                try:
                    if not fp.is_file():
                        continue
                    if glob_matcher is not None and not glob_matcher(
                        fp.relative_to(root).as_posix()
                    ):
                        continue
                    if fp.stat().st_size > self.max_file_size_bytes:
                        continue
                except (PermissionError, OSError, RuntimeError, ValueError):
                    continue

                if self.virtual_mode:
                    try:
                        virt_path = self._to_virtual_path(fp)  # type: ignore[attr-defined]
                    except (ValueError, OSError, RuntimeError):
                        continue
                else:
                    virt_path = str(fp)

                scanned_lines = 0
                try:
                    with fp.open(encoding="utf-8", errors="strict") as handle:
                        for line_num, raw_line in enumerate(handle, 1):
                            scanned_lines = line_num
                            if line_num % 2048 == 0 and time.monotonic() > deadline:
                                return results, True, None
                            if pattern not in raw_line:
                                continue
                            if max_count is not None and total >= max_count:
                                return results, True, _err_msg()
                            results.setdefault(virt_path, []).append(
                                (line_num, raw_line.rstrip("\n"))
                            )
                            total += 1
                except UnicodeDecodeError as exc:
                    if scanned_lines > 0 or virt_path in results:
                        file_errors.append(f"- {virt_path}: {_safe_detail(exc)}")
                except (OSError, RuntimeError) as exc:
                    file_errors.append(f"- {virt_path}: {_safe_detail(exc)}")
        except (OSError, RuntimeError) as exc:
            disp = self._display_path(base_full)  # type: ignore[attr-defined]
            msg = f"Grep of '{disp}' aborted: {_safe_detail(exc)}"
            return results, False, msg

        return results, False, _err_msg()


class PrunedFilesystemBackend(_PrunedWorkspaceMixin, FilesystemBackend):
    """FilesystemBackend skipping node_modules/.venv/.git/dist trees on glob & grep."""


class PrunedLocalShellSandbox(_PrunedWorkspaceMixin, LocalShellBackend):
    """LocalShellBackend skipping node_modules/.venv/.git/dist trees on glob & grep."""
