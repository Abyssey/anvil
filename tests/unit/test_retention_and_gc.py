"""Unit & lifecycle tests for bounded RAM LRU caches and TurnCheckpointStore disk GC."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import ToolMessage

from backend.app.domains.agent import ArtifactStore, DeepAgentHarness, ModelFactory
from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.middleware.subdir_agents import SubdirAgentsReadMiddleware
from backend.app.domains.agent.sandbox.checkpoints import TurnCheckpointStore
from backend.app.domains.agent.sandbox.file_read_state import FileReadTracker
from backend.app.domains.agent.sandbox.shell_guard import ShellGuard
from backend.app.domains.sessions import SessionService, SQLiteSessionRepository
from backend.app.domains.workspace import Project, WorkspaceInspector
from backend.app.main import create_app
from backend.app.shared.config import AppConfig
from backend.app.shared.sqlite import SQLiteDatabase


def test_app_config_reads_retention_env_vars(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("MAX_SESSION_CHECKPOINTS", "12")
    monkeypatch.setenv("MAX_CACHED_SESSIONS", "16")
    cfg = AppConfig.for_data_dir(tmp_path / "data")
    assert cfg.max_session_checkpoints == 12
    assert cfg.max_cached_sessions == 16

    monkeypatch.setenv("MAX_SESSION_CHECKPOINTS", "0")
    monkeypatch.setenv("MAX_CACHED_SESSIONS", "0")
    clamped = AppConfig.for_data_dir(tmp_path / "data2")
    assert clamped.max_session_checkpoints == 1
    assert clamped.max_cached_sessions == 1


def test_file_read_tracker_lru_evicts_oldest_and_touches_on_check(tmp_path: Path) -> None:
    files = [tmp_path / f"f{i}.txt" for i in range(4)]
    for idx, fpath in enumerate(files):
        fpath.write_text(f"v{idx}\n", encoding="utf-8")

    tracker = FileReadTracker(max_entries=3)
    tracker.record(files[0])
    tracker.record(files[1])
    tracker.record(files[2])

    # Touch f0 via check_writable so f1 becomes the least-recently-used entry.
    assert tracker.check_writable(files[0]) is None
    tracker.record(files[3])

    assert tracker.check_writable(files[0]) is None
    assert tracker.check_writable(files[2]) is None
    assert tracker.check_writable(files[3]) is None
    evicted_err = tracker.check_writable(files[1])
    assert evicted_err is not None and "not been read yet" in evicted_err


@pytest.mark.asyncio
async def test_subdir_agents_middleware_bounds_sessions_lru(tmp_path: Path) -> None:
    ws = tmp_path / "repo"
    sub = ws / "pkg"
    sub.mkdir(parents=True)
    (sub / "AGENTS.md").write_text("Use strict typing.\n", encoding="utf-8")
    (sub / "mod.py").write_text("x = 1\n", encoding="utf-8")

    mw = SubdirAgentsReadMiddleware(skip_root=True, max_sessions=2)

    async def _handler(req: Any) -> ToolMessage:
        return ToolMessage(
            content="x = 1\n",
            name="read_file",
            tool_call_id=str(req.tool_call["id"]),
            status="success",
        )

    async def _read_as(session_id: str) -> str:
        cat = rc.RunCatalog(
            session_id=session_id,
            workspace_path=ws,
            mode="ask",
            artifacts_dir=tmp_path / "art",
            shell_guard=ShellGuard(),
        )
        req: Any = SimpleNamespace(
            tool_call={"name": "read_file", "args": {"file_path": "/pkg/mod.py"}, "id": "tc-1"},
            state={},
        )
        async with rc.RunContext.activate(cat):
            res = await mw.awrap_tool_call(req, _handler)
        assert isinstance(res, ToolMessage)
        return str(res.content)

    # First read for s1 & s2 injects AGENTS.md; repeat read for s1 touches s1 as MRU.
    assert "<agents_md" in await _read_as("s1")
    assert "<agents_md" in await _read_as("s2")
    assert "<agents_md" not in await _read_as("s1")

    # Reading from s3 evicts s2 (LRU), while s1 stays cached.
    assert "<agents_md" in await _read_as("s3")
    assert "<agents_md" not in await _read_as("s1")
    assert "<agents_md" in await _read_as("s2")


def test_harness_read_trackers_lru_protects_active_runs(tmp_path: Path) -> None:
    cfg = AppConfig.for_data_dir(tmp_path / "data")
    cfg = AppConfig(**{**cfg.__dict__, "max_cached_sessions": 2})
    harness = DeepAgentHarness(
        config=cfg,
        artifact_store=ArtifactStore(cfg.artifacts_root),
        model_factory=ModelFactory(),
    )

    t1 = harness._get_read_tracker("s1")
    harness._active_runs["s1"] = rc.RunCatalog(
        session_id="s1",
        workspace_path=tmp_path,
        mode="auto",
        artifacts_dir=cfg.artifacts_root / "s1",
        shell_guard=ShellGuard(),
    )
    t2 = harness._get_read_tracker("s2")
    t3 = harness._get_read_tracker("s3")

    # s1 is active so s2 must be evicted instead of s1.
    assert "s1" in harness._read_trackers
    assert "s3" in harness._read_trackers
    assert "s2" not in harness._read_trackers
    assert harness._get_read_tracker("s1") is t1
    assert harness._get_read_tracker("s3") is t3
    assert harness._get_read_tracker("s2") is not t2


@pytest.mark.asyncio
async def test_session_service_locks_lru_protects_locked_and_active(tmp_path: Path) -> None:
    cfg = AppConfig.for_data_dir(tmp_path / "data")
    cfg = AppConfig(**{**cfg.__dict__, "max_cached_sessions": 2})
    cfg.ensure_directories()
    db = SQLiteDatabase(cfg.sqlite_path)
    await db.open()
    await db.initialize()
    try:
        repo = SQLiteSessionRepository(db)
        artifacts = ArtifactStore(cfg.artifacts_root)
        harness = DeepAgentHarness(
            config=cfg, artifact_store=artifacts, model_factory=ModelFactory()
        )

        async def _resolve(_pid: str | None, ws: str | None) -> Project:
            return Project(id="p1", name="repo", path=ws or str(tmp_path))

        service = SessionService(
            config=cfg,
            repo=repo,
            artifact_store=artifacts,
            workspace_inspector=WorkspaceInspector(),
            harness=harness,
            resolve_project=_resolve,
        )

        lock_s1 = service._get_session_lock("s1")
        await lock_s1.acquire()
        try:
            service._get_session_lock("s2")
            service._get_session_lock("s3")
            # s1 is currently locked so s2 is evicted while s1 and s3 remain.
            assert "s1" in service._session_locks
            assert "s3" in service._session_locks
            assert "s2" not in service._session_locks
        finally:
            lock_s1.release()
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_checkpoint_retention_noop_gc_revert_gc_and_orphan_sweep(tmp_path: Path) -> None:
    ws = tmp_path / "ws"
    ws.mkdir()
    target = ws / "app.txt"
    unchanged = ws / "unchanged.txt"
    target.write_text("v0\n", encoding="utf-8")
    unchanged.write_text("static-content\n", encoding="utf-8")

    store = TurnCheckpointStore(tmp_path / "checkpoints", max_checkpoints_per_session=2)
    sdir = store.session_dir("sess-gc")
    turns_dir = sdir / "turns"
    blobs_dir = sdir / "blobs"

    # 1. No-op turn baseline scan stores blobs transiently, then finalize sweeps them immediately.
    noop_cap = store.new_capture("sess-gc", ws)
    await noop_cap.capture_baseline()
    assert list(blobs_dir.iterdir()), "baseline scan should materialize blobs"
    cid_noop, changed_noop = await noop_cap.finalize()
    assert cid_noop is None and changed_noop == []
    assert list(blobs_dir.iterdir()) == []

    # 2. Three modifying turns with retention=2 keep only the newest 2 manifests and their 2 blobs.
    cids: list[str] = []
    for step in range(1, 4):
        cap = store.new_capture("sess-gc", ws)
        await cap.capture_baseline()
        target.write_text(f"v{step}\n", encoding="utf-8")
        cid, changed = await cap.finalize()
        assert cid is not None and changed == ["app.txt"]
        cids.append(cid)

    surviving_turns = sorted(p.stem for p in turns_dir.glob("*.json"))
    assert surviving_turns == sorted(cids[1:])
    assert len(list(blobs_dir.iterdir())) == 2

    # 3. Reverting the newest checkpoint restores v2 and sweeps the unreferenced blob.
    restored = await store.revert_checkpoints("sess-gc", ws, [cids[2]])
    assert restored == ["app.txt"]
    assert target.read_text(encoding="utf-8") == "v2\n"
    assert [p.stem for p in turns_dir.glob("*.json")] == [cids[1]]
    assert len(list(blobs_dir.iterdir())) == 1

    # 4. Orphan session directory sweep deletes stale folders while keeping valid & active ones.
    orphan_dir = store.session_dir("deleted-sess")
    (orphan_dir / "blobs").mkdir(parents=True)
    (orphan_dir / "blobs" / "deadbeef").write_bytes(b"stale")
    active_dir = store.session_dir("active-in-flight")
    (active_dir / "blobs").mkdir(parents=True)

    pruned = store.prune_orphaned_sessions({"sess-gc"}, active_session_ids={"active-in-flight"})
    assert pruned == 1
    assert not orphan_dir.exists()
    assert sdir.exists()
    assert active_dir.exists()


def test_app_lifespan_prunes_orphaned_checkpoint_directories(tmp_path: Path) -> None:
    ws = tmp_path / "repo"
    ws.mkdir()
    data_dir = tmp_path / "data"
    orphan = data_dir / "checkpoints" / "orphan-session-99" / "blobs"
    orphan.mkdir(parents=True)
    (orphan / "abc123").write_bytes(b"stale")

    cfg = AppConfig.for_data_dir(
        data_dir,
        default_workspace_path=ws,
        frontend_dist_dir=tmp_path / "missing-dist",
    )
    app = create_app(config=cfg)
    with TestClient(app) as client:
        resp = client.get("/api/sessions")
        assert resp.status_code == 200
        assert not (data_dir / "checkpoints" / "orphan-session-99").exists()
