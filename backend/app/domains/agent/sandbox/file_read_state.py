"""Per-session file read-state tracker enforcing read-before-edit and stale-write checks."""

from __future__ import annotations

import hashlib
import threading
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path

_CHUNK_BYTES = 65_536
_DEFAULT_MAX_ENTRIES = 512


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(_CHUNK_BYTES):
            h.update(chunk)
    return h.hexdigest()


@dataclass(frozen=True)
class FileStamp:
    """Captured disk metadata and content digest when a session last read or wrote a file."""

    mtime_ns: int
    size: int
    sha256: str


class FileReadTracker:
    """Thread-safe session-local tracker matching Claude Code read-before-edit guarantees."""

    def __init__(self, *, max_entries: int = _DEFAULT_MAX_ENTRIES) -> None:
        self._lock = threading.Lock()
        self._max_entries = max(1, max_entries)
        self._stamps: OrderedDict[Path, FileStamp] = OrderedDict()

    def _put_stamp_locked(self, resolved: Path, stamp: FileStamp) -> None:
        self._stamps[resolved] = stamp
        self._stamps.move_to_end(resolved)
        while len(self._stamps) > self._max_entries:
            self._stamps.popitem(last=False)

    def record(self, real_path: Path) -> None:
        """Record current disk metadata and SHA-256 hash after reading or writing *real_path*."""
        resolved = real_path.resolve()
        try:
            st = resolved.stat()
        except OSError:
            return
        if not resolved.is_file():
            return
        try:
            digest = _sha256_file(resolved)
        except OSError:
            return
        with self._lock:
            self._put_stamp_locked(
                resolved,
                FileStamp(mtime_ns=st.st_mtime_ns, size=st.st_size, sha256=digest),
            )

    def check_writable(self, real_path: Path) -> str | None:
        """Return an error string if *real_path* was unread or changed on disk since last read."""
        resolved = real_path.resolve()
        if not resolved.exists() and not resolved.is_symlink():
            return None
        with self._lock:
            stamp = self._stamps.get(resolved)
            if stamp is not None:
                self._stamps.move_to_end(resolved)
        if stamp is None:
            return "File has not been read yet. Read it first before writing to it."
        try:
            st = resolved.stat()
        except FileNotFoundError:
            return None
        except OSError:
            return "File could not be inspected before writing. Read it again first."
        if st.st_mtime_ns == stamp.mtime_ns and st.st_size == stamp.size:
            return None
        try:
            current_hash = _sha256_file(resolved)
        except OSError:
            return "File has been modified since read. Read it again before writing."
        if current_hash == stamp.sha256:
            with self._lock:
                self._put_stamp_locked(
                    resolved,
                    FileStamp(mtime_ns=st.st_mtime_ns, size=st.st_size, sha256=current_hash),
                )
            return None
        return (
            "File has been modified since read, either by the user or by another process. "
            "Read it again before writing."
        )

    def forget(self, real_path: Path) -> None:
        """Remove tracked read state after a file is deleted."""
        with self._lock:
            self._stamps.pop(real_path.resolve(), None)

    def clear(self) -> None:
        """Reset all tracked read state for the session."""
        with self._lock:
            self._stamps.clear()
