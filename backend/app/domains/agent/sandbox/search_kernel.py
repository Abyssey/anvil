"""Pure plain-data workspace glob/grep kernel (PyO3 acceleration seam)."""

from __future__ import annotations

import os
from pathlib import Path, PurePosixPath

from deepagents.backends.utils import InvalidGlobPatternError, compile_grep_include_glob

_HARD_MAX_FILES = 100_000


def _compile_glob(pattern: str):
    try:
        return compile_grep_include_glob(pattern)
    except InvalidGlobPatternError as exc:
        raise ValueError(str(exc)) from exc


def _validate_abs_dir(path_str: str, label: str) -> Path:
    if not path_str or "\x00" in path_str or not os.path.isabs(path_str):
        msg = f"{label} must be an absolute path"
        raise ValueError(msg)
    resolved = Path(path_str).resolve()
    if resolved == Path("/"):
        msg = f"Refusing to scan filesystem root for {label}"
        raise ValueError(msg)
    return resolved


def _to_virt_path(full_path: Path, cwd: Path) -> str | None:
    try:
        rel = full_path.resolve().relative_to(cwd).as_posix()
    except (OSError, RuntimeError, ValueError):
        return None
    return "/" if rel == "." else f"/{rel}"


def _walk_sorted_files(
    search_root: Path, ignored: frozenset[str], max_files: int
) -> tuple[list[Path], bool]:
    cap = _HARD_MAX_FILES if max_files < 0 else min(max_files, _HARD_MAX_FILES)
    collected: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(search_root, followlinks=False):
        dirnames[:] = sorted(
            d
            for d in dirnames
            if d not in ignored and not os.path.islink(os.path.join(dirpath, d))
        )
        cur = Path(dirpath)
        for fname in sorted(filenames):
            if len(collected) >= cap:
                return collected, True
            collected.append(cur / fname)
    return collected, False


def _split_lines_universal(text: str) -> list[str]:
    if not text:
        return []
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    if normalized.endswith("\n"):
        normalized = normalized[:-1]
    return normalized.split("\n")


def glob_workspace_files(
    search_dir: str,
    cwd_dir: str,
    pattern: str,
    ignored_dirs: list[str],
    virtual_mode: bool,
    max_files: int,
) -> dict[str, object]:
    """Walk *search_dir* skipping *ignored_dirs* and return matching regular files."""
    matches_pattern = _compile_glob(pattern)
    search_root = _validate_abs_dir(search_dir, "search_dir")
    cwd = _validate_abs_dir(cwd_dir, "cwd_dir")
    if not search_root.is_dir():
        return {"entries": [], "truncated": False}

    ignored = frozenset(ignored_dirs)
    files, truncated = _walk_sorted_files(search_root, ignored, max_files)
    entries: list[dict[str, object]] = []

    for matched_path in files:
        try:
            rel_path = matched_path.relative_to(search_root).as_posix()
        except ValueError:
            continue
        if not matches_pattern(rel_path):
            continue
        try:
            if not matched_path.is_file():
                continue
        except (PermissionError, OSError, RuntimeError):
            continue
        if virtual_mode:
            out_path = _to_virt_path(matched_path, cwd)
            if out_path is None:
                continue
        else:
            out_path = str(matched_path)
        try:
            st = matched_path.stat()
            entries.append(
                {"path": out_path, "size": int(st.st_size), "mtime_us": int(st.st_mtime_ns // 1000)}
            )
        except OSError:
            entries.append({"path": out_path, "size": -1, "mtime_us": 0})

    entries.sort(key=lambda item: str(item["path"]))
    return {"entries": entries, "truncated": truncated}


def grep_workspace_files(
    base_path: str,
    cwd_dir: str,
    pattern: str,
    include_glob: str | None,
    ignored_dirs: list[str],
    max_file_size_bytes: int,
    max_count: int,
    virtual_mode: bool,
    max_files: int,
) -> dict[str, object]:
    """Fixed-string UTF-8 grep across pruned workspace files with bounded count."""
    glob_matcher = _compile_glob(include_glob) if include_glob else None
    base_full = _validate_abs_dir(base_path, "base_path")
    cwd = _validate_abs_dir(cwd_dir, "cwd_dir")
    if not base_full.exists():
        return {"matches": [], "truncated": False, "file_errors": []}

    root = base_full if base_full.is_dir() else base_full.parent
    ignored = frozenset(ignored_dirs)
    if base_full == root:
        files, walk_truncated = _walk_sorted_files(root, ignored, max_files)
    else:
        files, walk_truncated = ([base_full] if max_files != 0 else []), (max_files == 0)

    hits: list[list[object]] = []
    file_errors: list[str] = []

    for fp in files:
        try:
            if not fp.is_file():
                continue
            if glob_matcher is not None:
                rel = PurePosixPath(fp.relative_to(root).as_posix()).as_posix()
                if not glob_matcher(rel):
                    continue
            if max_file_size_bytes >= 0 and fp.stat().st_size > max_file_size_bytes:
                continue
        except (PermissionError, OSError, RuntimeError, ValueError):
            continue

        if virtual_mode:
            virt_path = _to_virt_path(fp, cwd)
            if virt_path is None:
                continue
        else:
            virt_path = str(fp)

        try:
            raw = fp.read_bytes()
        except (OSError, RuntimeError) as exc:
            detail = exc.strerror if isinstance(exc, OSError) else str(exc)
            label = f"{type(exc).__name__}: {detail}" if detail else type(exc).__name__
            file_errors.append(f"- {virt_path}: {label}")
            continue

        try:
            text = raw.decode("utf-8", errors="strict")
        except UnicodeDecodeError:
            continue

        if pattern and pattern not in text:
            continue

        for line_num, line in enumerate(_split_lines_universal(text), 1):
            if pattern not in line:
                continue
            if max_count >= 0 and len(hits) >= max_count:
                return {"matches": hits, "truncated": True, "file_errors": file_errors}
            hits.append([virt_path, line_num, line])

    return {"matches": hits, "truncated": walk_truncated, "file_errors": file_errors}
# >>> rust-anything: workspace-search-kernel is on. `rust-anything disable ../../../../../rust/workspace-search-kernel` removes this block.
def _rust_anything_workspace_search_kernel():
    import importlib, os, sys
    mode = os.environ.get("RUST_ANYTHING_MODE")
    if mode == "old" or os.environ.get("RUST_ANYTHING_UNIT_WORKSPACE_SEARCH_KERNEL") == "original":
        return
    at = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../../../rust/workspace-search-kernel/python"))
    sys.path.insert(0, at)
    try:
        native = importlib.import_module("workspace_search_kernel")
    except ImportError:
        if mode == "new":
            raise
        return
    finally:
        sys.path.remove(at)
    globals().update({name: getattr(native, name) for name in ["glob_workspace_files", "grep_workspace_files"]})


_rust_anything_workspace_search_kernel()
del _rust_anything_workspace_search_kernel
# <<< rust-anything: workspace-search-kernel
