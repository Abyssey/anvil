from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import shutil
import stat
import time
import uuid
from collections.abc import Iterator
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from backend.app.domains.agent import run_context as rc
from backend.app.shared import fs
from backend.app.shared.errors import DomainError, InvalidWorkspaceError, PathEscapeError

logger = logging.getLogger(__name__)
_RACY_WINDOW_NS = 2_000_000_000
_MAX_SNAPSHOT_FILE_BYTES = 2 * 1024 * 1024
_MAX_SCANNED_FILES = 5_000


def _walk_workspace(root: Path) -> Iterator[tuple[Path, str]]:
    if not root.is_dir():
        return
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = sorted(
            d for d in dirnames
            if d not in rc.CP_IGNORED and not os.path.islink(os.path.join(dirpath, d))
        )
        for fname in sorted(filenames):
            if fname not in rc.CP_IGNORED:
                full = Path(dirpath) / fname
                yield full, full.relative_to(root).as_posix()


@dataclass
class CheckpointCapture:
    store: TurnCheckpointStore
    session_id: str
    workspace_path: Path
    _scan: tuple[dict[str, tuple[str, int]], dict[str, Any], int, set[str], bool] | None = None
    _extra: dict[str, dict[str, Any]] = field(default_factory=dict)
    _done: tuple[str | None, list[str]] | None = None

    async def capture_baseline(self) -> None:
        if self._scan is None:
            self._scan = await asyncio.to_thread(
                self.store._scan_workspace, self.session_id, self.workspace_path, store_blobs=True
            )

    async def snapshot_before_write(self, virtual_or_rel_path: str) -> None:
        clean = virtual_or_rel_path.strip().lstrip("/")
        known = self._scan[0] if self._scan else {}
        if (
            clean and not fs.is_non_workspace_virtual_path(clean)
            and clean not in known and clean not in self._extra
        ):
            entry = await asyncio.to_thread(
                self.store.snapshot_single_file, self.session_id, self.workspace_path, clean
            )
            if entry is not None:
                self._extra[clean] = entry

    async def finalize(self) -> tuple[str | None, list[str]]:
        if self._done is None:
            self._done = (
                (None, []) if self._scan is None and not self._extra
                else await asyncio.to_thread(self.store._finalize_capture, self)
            )
        return self._done[0], list(self._done[1])

    async def rotate_segment(self) -> tuple[str | None, list[str]]:
        had_scan = self._scan is not None
        cid, changed = await self.finalize()
        self._scan, self._extra, self._done = None, {}, None
        if had_scan:
            await self.capture_baseline()
        return cid, changed


@dataclass(frozen=True)
class WorkspaceScanBaseline:
    """Prior workspace scan hashes & stat fingerprints for fast incremental rescans."""

    hashes: dict[str, tuple[str, int]]
    stats: dict[str, Any]
    cutoff_ns: int = 0


class TurnCheckpointStore:
    def __init__(self, checkpoints_root: Path) -> None:
        self._root = checkpoints_root.resolve()
    def session_dir(self, session_id: str) -> Path:
        return fs.resolve_confined(self._root, fs.validate_safe_id(session_id), reject_root=True)
    def delete_session_checkpoints(self, session_id: str) -> None:
        if (sdir := self.session_dir(session_id)).exists():
            shutil.rmtree(sdir, ignore_errors=True)
    def new_capture(self, session_id: str, workspace_path: Path) -> CheckpointCapture:
        return CheckpointCapture(self, session_id, workspace_path.resolve())
    def _write_blob(self, blobs_dir: Path, raw: bytes) -> str:
        digest = hashlib.sha256(raw).hexdigest()
        if not (blob_path := blobs_dir / digest).exists():
            fs.atomic_write(blob_path, raw)
        return digest

    def snapshot_single_file(
        self, session_id: str, workspace_path: Path, rel_path: str
    ) -> dict[str, Any] | None:
        root = workspace_path.resolve()
        with suppress(PathEscapeError, OSError):
            target = fs.resolve_confined(root, rel_path, reject_root=True)
            if any(p in rc.CP_IGNORED for p in target.relative_to(root).parts):
                return None
            if not target.exists():
                return {"existed": False}
            if (
                not target.is_symlink() and target.is_file()
                and (st := target.stat()).st_size <= _MAX_SNAPSHOT_FILE_BYTES
            ):
                sha = self._write_blob(self.session_dir(session_id) / "blobs", target.read_bytes())
                return {"existed": True, "sha256": sha, "mode": stat.S_IMODE(st.st_mode)}
        return None

    def _scan_workspace(
        self,
        session_id: str,
        workspace_path: Path,
        *,
        store_blobs: bool,
        baseline: WorkspaceScanBaseline | None = None,
    ) -> tuple[dict[str, tuple[str, int]], dict[str, Any], int, set[str], bool]:
        started_ns, scanned = time.time_ns(), 0
        blobs = self.session_dir(session_id) / "blobs" if store_blobs else None
        hashes: dict[str, tuple[str, int]] = {}
        stats, skipped = {}, set()
        for full, rel in _walk_workspace(workspace_path.resolve()):
            if scanned >= _MAX_SCANNED_FILES:
                ev = "checkpoint.scan_limit_reached"
                logger.warning(
                    ev, extra={"event": ev, "session_id": session_id, "limit": _MAX_SCANNED_FILES}
                )
                return hashes, stats, started_ns, skipped, True
            if full.is_symlink():
                skipped.add(rel)
                continue
            with suppress(OSError):
                st = full.stat()
                if not stat.S_ISREG(st.st_mode) or st.st_size > _MAX_SNAPSHOT_FILE_BYTES:
                    if stat.S_ISREG(st.st_mode):
                        skipped.add(rel)
                    continue
                stamp = (st.st_mtime_ns, st.st_ctime_ns, st.st_size, st.st_ino)
                if (
                    blobs is None
                    and baseline is not None
                    and baseline.cutoff_ns > 0
                    and rel in baseline.hashes
                    and baseline.stats.get(rel) == stamp
                    and st.st_mtime_ns < baseline.cutoff_ns
                ):
                    hashes[rel] = baseline.hashes[rel]
                else:
                    raw = full.read_bytes()
                    sha = self._write_blob(blobs, raw) if blobs else hashlib.sha256(raw).hexdigest()
                    hashes[rel], stats[rel] = (sha, stat.S_IMODE(st.st_mode)), stamp
                scanned += 1
        return hashes, stats, started_ns, skipped, False

    def scan_and_store_blobs(
        self, session_id: str, workspace_path: Path
    ) -> dict[str, tuple[str, int]]:
        return self._scan_workspace(session_id, workspace_path, store_blobs=True)[0]

    def _finalize_capture(self, cap: CheckpointCapture) -> tuple[str | None, list[str]]:
        root = cap.workspace_path.resolve()
        base_h, base_st, started_ns, skipped, truncated = cap._scan or ({}, {}, 0, set(), False)
        cur_scan = (
            self._scan_workspace(
                cap.session_id,
                root,
                store_blobs=False,
                baseline=WorkspaceScanBaseline(
                    hashes=base_h, stats=base_st, cutoff_ns=max(0, started_ns - _RACY_WINDOW_NS)
                ),
            )[0]
            if cap._scan is not None
            else {}
        )
        cur_h = {k: v[0] for k, v in cur_scan.items()}
        cands = (set(base_h) | set(cur_h) | set(cap._extra)) if cap._scan else set(cap._extra)
        baseline: dict[str, dict[str, Any]] = {}
        for rel in sorted(cands):
            if rel in base_h:
                if cur_h.get(rel) != base_h[rel][0]:
                    baseline[rel] = {
                        "existed": True, "sha256": base_h[rel][0], "mode": base_h[rel][1]
                    }
            elif entry := cap._extra.get(rel):
                t = root / rel
                if entry.get("existed"):
                    sha = (
                        hashlib.sha256(t.read_bytes()).hexdigest()
                        if t.is_file() and not t.is_symlink() else None
                    )
                    if sha != entry.get("sha256", ""):
                        baseline[rel] = entry
                elif t.exists() or t.is_symlink():
                    baseline[rel] = {"existed": False}
            elif rel not in skipped and rel in cur_h:
                with suppress(OSError):
                    is_old = truncated and started_ns > 0 and (
                        (root / rel).lstat().st_mtime_ns < started_ns
                    )
                    if not is_old:
                        baseline[rel] = {"existed": False}
        if not baseline:
            return None, []
        cid, changed = uuid.uuid4().hex[:12], sorted(baseline)
        raw = json.dumps({
            "checkpoint_id": cid, "session_id": cap.session_id,
            "created_at": datetime.now(UTC).isoformat(),
            "changed_files": changed, "baseline_files": baseline,
        }, ensure_ascii=False, indent=2).encode("utf-8")
        fs.atomic_write(self.session_dir(cap.session_id) / "turns" / f"{cid}.json", raw)
        return cid, changed

    async def revert_checkpoints(
        self, session_id: str, workspace_path: Path, checkpoint_ids_newest_first: list[str]
    ) -> list[str]:
        return await asyncio.to_thread(
            self._revert_sync, session_id, workspace_path, checkpoint_ids_newest_first
        )

    def _revert_sync(self, session_id: str, ws: Path, checkpoint_ids: list[str]) -> list[str]:
        if not (root := ws.resolve()).is_dir():
            raise InvalidWorkspaceError(str(ws))
        sdir = self.session_dir(session_id)
        turns_dir, blobs_dir, manifests, ops = sdir / "turns", sdir / "blobs", [], []
        for cid in checkpoint_ids:
            if not (mpath := turns_dir / f"{fs.validate_safe_id(cid)}.json").is_file():
                continue
            raw_files = json.loads(mpath.read_text(encoding="utf-8")).get("baseline_files") or {}
            for rel_path, entry in raw_files.items():
                if isinstance(rel_path, str) and isinstance(entry, dict):
                    target, _ = fs.resolve_lexical_confined(root, rel_path)
                    blob: Path | None = None
                    if entry.get("existed"):
                        blob = blobs_dir / fs.validate_safe_id(str(entry.get("sha256") or ""))
                        if not blob.is_file():
                            msg = f"Checkpoint blob missing for '{rel_path}'."
                            raise DomainError(msg, status_code=409, code="CHECKPOINT_BLOB_MISSING")
                    mval = entry.get("mode")
                    ops.append((rel_path, target, blob, mval if isinstance(mval, int) else None))
            manifests.append(mpath)
        restored: set[str] = set()
        for rel_path, target, blob, mode in ops:
            if target.is_symlink() or target.is_file():
                target.unlink(missing_ok=True)
            elif target.is_dir():
                shutil.rmtree(target, ignore_errors=True)
            if blob is not None:
                fs.atomic_write(target, blob.read_bytes(), mode=mode)
            else:
                cur = target.parent
                while cur != root and cur.is_relative_to(root):
                    try:
                        cur.rmdir()
                    except OSError:
                        break
                    cur = cur.parent
            restored.add(rel_path)
        for mpath in manifests:
            mpath.unlink(missing_ok=True)
        return sorted(restored)
