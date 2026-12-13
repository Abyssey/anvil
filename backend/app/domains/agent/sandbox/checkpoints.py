from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import shutil
import stat
import threading
import time
import uuid
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.sandbox.checkpoint_scanner import scan_workspace_entries
from backend.app.shared import fs
from backend.app.shared.errors import DomainError, InvalidWorkspaceError, PathEscapeError

logger = logging.getLogger(__name__)
_RACY_WINDOW_NS = 2_000_000_000
_MAX_SNAPSHOT_FILE_BYTES = 2 * 1024 * 1024
_MAX_SCANNED_FILES = 5_000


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
            cancel_event = threading.Event()
            try:
                self._scan = await asyncio.to_thread(
                    self.store._scan_workspace,
                    self.session_id,
                    self.workspace_path,
                    store_blobs=True,
                    cancel_event=cancel_event,
                )
            except BaseException:
                cancel_event.set()
                raise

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
        cid, changed = await self.finalize()
        self._scan, self._extra, self._done = None, {}, None
        return cid, changed


@dataclass(frozen=True)
class WorkspaceScanBaseline:
    """Prior workspace scan hashes & stat fingerprints for fast incremental rescans."""

    hashes: dict[str, tuple[str, int]]
    stats: dict[str, Any]
    cutoff_ns: int = 0


class TurnCheckpointStore:
    def __init__(
        self, checkpoints_root: Path, *, max_checkpoints_per_session: int = 30
    ) -> None:
        self._root = checkpoints_root.resolve()
        self._max_checkpoints_per_session = max(1, max_checkpoints_per_session)

    def session_dir(self, session_id: str) -> Path:
        return fs.resolve_confined(self._root, fs.validate_safe_id(session_id), reject_root=True)

    def delete_session_checkpoints(self, session_id: str) -> None:
        if (sdir := self.session_dir(session_id)).exists():
            shutil.rmtree(sdir, ignore_errors=True)

    def prune_orphaned_sessions(
        self,
        valid_session_ids: set[str],
        *,
        active_session_ids: set[str] | None = None,
    ) -> int:
        """Delete checkpoint folders whose session_id no longer exists in SQLite."""
        if not self._root.is_dir():
            return 0
        protected = valid_session_ids | (active_session_ids or set())
        removed = 0
        for entry in list(self._root.iterdir()):
            if not entry.is_dir() or entry.is_symlink() or entry.name in protected:
                continue
            shutil.rmtree(entry, ignore_errors=True)
            removed += 1
        if removed:
            logger.info(
                "checkpoint.orphans_pruned",
                extra={"event": "checkpoint.orphans_pruned", "removed_sessions": removed},
            )
        return removed

    def _prune_session_checkpoints_and_blobs(
        self,
        session_id: str,
        *,
        protected_blobs: set[str] | None = None,
    ) -> tuple[int, int]:
        """Enforce per-session retention limit and delete unreferenced blobs."""
        sdir = self.session_dir(session_id)
        turns_dir, blobs_dir = sdir / "turns", sdir / "blobs"
        manifests: list[tuple[str, int, str, Path, dict[str, Any]]] = []
        if turns_dir.is_dir():
            for mpath in turns_dir.glob("*.json"):
                if not mpath.is_file() or mpath.is_symlink():
                    continue
                created_at, payload, mtime_ns = "", {}, 0
                with suppress(OSError, ValueError, json.JSONDecodeError):
                    mtime_ns = mpath.stat().st_mtime_ns
                    parsed = json.loads(mpath.read_text(encoding="utf-8"))
                    if isinstance(parsed, dict):
                        payload = parsed
                        raw_ts = parsed.get("created_at")
                        created_at = raw_ts if isinstance(raw_ts, str) else ""
                manifests.append((created_at, mtime_ns, mpath.name, mpath, payload))
        manifests.sort(key=lambda item: (item[0], item[1], item[2]), reverse=True)
        turns_removed = 0
        kept = manifests[: self._max_checkpoints_per_session]
        for _, _, _, old_path, _ in manifests[self._max_checkpoints_per_session :]:
            old_path.unlink(missing_ok=True)
            turns_removed += 1
        referenced: set[str] = set(protected_blobs or ())
        for _, _, _, _, payload in kept:
            base_files = payload.get("baseline_files")
            if not isinstance(base_files, dict):
                continue
            for entry in base_files.values():
                if isinstance(entry, dict) and entry.get("existed"):
                    sha = entry.get("sha256")
                    if isinstance(sha, str) and sha:
                        referenced.add(sha)
        blobs_removed = 0
        if blobs_dir.is_dir():
            for blob_path in list(blobs_dir.iterdir()):
                if not blob_path.is_file() or blob_path.is_symlink():
                    continue
                if blob_path.name not in referenced:
                    blob_path.unlink(missing_ok=True)
                    blobs_removed += 1
        if turns_removed or blobs_removed:
            logger.info(
                "checkpoint.session_pruned",
                extra={
                    "event": "checkpoint.session_pruned",
                    "session_id": session_id,
                    "turns_removed": turns_removed,
                    "blobs_removed": blobs_removed,
                },
            )
        return turns_removed, blobs_removed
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
        cancel_event: threading.Event | None = None,
    ) -> tuple[dict[str, tuple[str, int]], dict[str, Any], int, set[str], bool]:
        started_ns = time.time_ns()
        if cancel_event is not None and cancel_event.is_set():
            return {}, {}, started_ns, set(), True
        blobs = str(self.session_dir(session_id) / "blobs") if store_blobs else None
        base_hashes: dict[str, list[object]] = (
            {k: [v[0], v[1]] for k, v in baseline.hashes.items()}
            if baseline is not None
            else {}
        )
        base_stats: dict[str, list[int]] = (
            {k: [int(x) for x in v] for k, v in baseline.stats.items()}
            if baseline is not None
            else {}
        )
        cutoff_us = (baseline.cutoff_ns // 1_000) if baseline is not None else 0
        out = scan_workspace_entries(
            str(workspace_path.resolve()),
            blobs,
            sorted(rc.CP_IGNORED),
            _MAX_SNAPSHOT_FILE_BYTES,
            _MAX_SCANNED_FILES,
            base_hashes,
            base_stats,
            cutoff_us,
        )
        raw_hashes = out.get("hashes")
        hashes: dict[str, tuple[str, int]] = {}
        if isinstance(raw_hashes, dict):
            for rel, pair in raw_hashes.items():
                if isinstance(pair, list) and len(pair) >= 2:
                    hashes[str(rel)] = (str(pair[0]), int(pair[1]))
        raw_stats = out.get("stats")
        stats: dict[str, Any] = {}
        if isinstance(raw_stats, dict):
            for rel, stamp in raw_stats.items():
                if isinstance(stamp, list):
                    stats[str(rel)] = tuple(int(x) for x in stamp)
        raw_skipped = out.get("skipped")
        skipped: set[str] = (
            {str(s) for s in raw_skipped} if isinstance(raw_skipped, list) else set()
        )
        truncated = bool(out.get("truncated", False))
        if truncated:
            ev = "checkpoint.scan_limit_reached"
            logger.warning(
                ev, extra={"event": ev, "session_id": session_id, "limit": _MAX_SCANNED_FILES}
            )
        return hashes, stats, started_ns, skipped, truncated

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
            if (entry := cap._extra.get(rel)) is not None:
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
            elif rel in base_h:
                if cur_h.get(rel) != base_h[rel][0]:
                    baseline[rel] = {
                        "existed": True, "sha256": base_h[rel][0], "mode": base_h[rel][1]
                    }
            elif rel not in skipped and rel in cur_h:
                with suppress(OSError):
                    is_old = truncated and started_ns > 0 and (
                        (root / rel).lstat().st_mtime_ns < started_ns
                    )
                    if not is_old:
                        baseline[rel] = {"existed": False}
        if not baseline:
            self._prune_session_checkpoints_and_blobs(cap.session_id)
            return None, []
        cid, changed = uuid.uuid4().hex[:12], sorted(baseline)
        raw = json.dumps({
            "checkpoint_id": cid, "session_id": cap.session_id,
            "created_at": datetime.now(UTC).isoformat(),
            "changed_files": changed, "baseline_files": baseline,
        }, ensure_ascii=False, indent=2).encode("utf-8")
        fs.atomic_write(self.session_dir(cap.session_id) / "turns" / f"{cid}.json", raw)
        self._prune_session_checkpoints_and_blobs(cap.session_id)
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
        self._prune_session_checkpoints_and_blobs(session_id)
        return sorted(restored)
