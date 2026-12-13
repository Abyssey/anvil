"""Pure plain-data workspace checkpoint scanner (PyO3 acceleration seam)."""

from __future__ import annotations

import hashlib
import os
import stat
import tempfile
from contextlib import suppress
from pathlib import Path

_HARD_MAX_SCANNED_FILES = 50_000


def _validate_abs_path(path_str: str, label: str) -> Path:
    if not path_str or "\x00" in path_str or not os.path.isabs(path_str):
        msg = f"{label} must be an absolute path"
        raise ValueError(msg)
    resolved = Path(path_str).resolve()
    if resolved == Path("/"):
        msg = f"Refusing to scan filesystem root for {label}"
        raise ValueError(msg)
    return resolved


def _atomic_write_blob(blobs_dir: Path, raw: bytes) -> str:
    digest = hashlib.sha256(raw).hexdigest()
    blob_path = blobs_dir / digest
    if blob_path.exists():
        return digest
    blobs_dir.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".blob-", dir=blobs_dir)
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(raw)
        os.replace(tmp_path, blob_path)
    except BaseException:
        with suppress(OSError):
            tmp_path.unlink(missing_ok=True)
        raise
    return digest


def scan_workspace_entries(
    workspace_dir: str,
    blobs_dir: str | None,
    ignored_names: list[str],
    max_file_bytes: int,
    max_scanned_files: int,
    baseline_hashes: dict[str, list[object]],
    baseline_stats: dict[str, list[int]],
    baseline_cutoff_us: int,
) -> dict[str, object]:
    """Scan *workspace_dir*, hash regular files, optionally store content-addressed blobs."""
    root = _validate_abs_path(workspace_dir, "workspace_dir")
    blobs_path: Path | None = None
    if blobs_dir is not None and blobs_dir != "":
        blobs_path = _validate_abs_path(blobs_dir, "blobs_dir")

    if not root.is_dir():
        return {"hashes": {}, "stats": {}, "skipped": [], "truncated": False}

    ignored = frozenset(ignored_names)
    cap = (
        _HARD_MAX_SCANNED_FILES
        if max_scanned_files < 0
        else min(max_scanned_files, _HARD_MAX_SCANNED_FILES)
    )
    max_bytes = max(0, max_file_bytes)

    hashes: dict[str, list[object]] = {}
    stats: dict[str, list[int]] = {}
    skipped: set[str] = set()
    scanned = 0

    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = sorted(
            d
            for d in dirnames
            if d not in ignored and not os.path.islink(os.path.join(dirpath, d))
        )
        cur_dir = Path(dirpath)
        for fname in sorted(filenames):
            if fname in ignored:
                continue
            if scanned >= cap:
                return {
                    "hashes": hashes,
                    "stats": stats,
                    "skipped": sorted(skipped),
                    "truncated": True,
                }
            full = cur_dir / fname
            rel = full.relative_to(root).as_posix()
            if full.is_symlink():
                skipped.add(rel)
                continue
            with suppress(OSError):
                st = full.stat()
                if not stat.S_ISREG(st.st_mode) or st.st_size > max_bytes:
                    if stat.S_ISREG(st.st_mode):
                        skipped.add(rel)
                    continue
                mtime_us = int(st.st_mtime_ns // 1_000)
                ctime_us = int(st.st_ctime_ns // 1_000)
                stamp = [mtime_us, ctime_us, int(st.st_size), int(st.st_ino)]
                if (
                    blobs_path is None
                    and baseline_cutoff_us > 0
                    and rel in baseline_hashes
                    and baseline_stats.get(rel) == stamp
                    and mtime_us < baseline_cutoff_us
                ):
                    hashes[rel] = list(baseline_hashes[rel])
                else:
                    raw = full.read_bytes()
                    sha = (
                        _atomic_write_blob(blobs_path, raw)
                        if blobs_path is not None
                        else hashlib.sha256(raw).hexdigest()
                    )
                    hashes[rel] = [sha, int(stat.S_IMODE(st.st_mode))]
                    stats[rel] = stamp
                scanned += 1

    return {
        "hashes": hashes,
        "stats": stats,
        "skipped": sorted(skipped),
        "truncated": False,
    }
# >>> rust-anything: checkpoint-scanner is on. `rust-anything disable ../../../../../rust/checkpoint-scanner` removes this block.
def _rust_anything_checkpoint_scanner():
    import importlib, os, sys
    mode = os.environ.get("RUST_ANYTHING_MODE")
    if mode == "old" or os.environ.get("RUST_ANYTHING_UNIT_CHECKPOINT_SCANNER") == "original":
        return
    at = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../../../rust/checkpoint-scanner/python"))
    sys.path.insert(0, at)
    try:
        native = importlib.import_module("checkpoint_scanner")
    except ImportError:
        if mode == "new":
            raise
        return
    finally:
        sys.path.remove(at)
    globals().update({name: getattr(native, name) for name in ["scan_workspace_entries"]})


_rust_anything_checkpoint_scanner()
del _rust_anything_checkpoint_scanner
# <<< rust-anything: checkpoint-scanner
