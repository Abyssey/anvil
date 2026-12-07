"""Tests for persistent project/session rename, pin ordering, and SQLite migrations."""

from __future__ import annotations

import sqlite3
import subprocess
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app.main import create_app
from backend.app.shared.config import AppConfig


def _init_git_repo(repo: Path) -> None:
    repo.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.name", "Test User"], cwd=repo, check=True)
    (repo / "README.md").write_text("# Demo\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True)


def test_project_rename_and_pin_preserve_disk_folder_and_persist(tmp_path: Path) -> None:
    default_ws = tmp_path / "default_ws"
    repo_a = tmp_path / "alpha_disk_dir"
    repo_b = tmp_path / "beta_disk_dir"
    _init_git_repo(default_ws)
    _init_git_repo(repo_a)
    _init_git_repo(repo_b)

    data_dir = tmp_path / ".data"
    cfg = AppConfig.for_data_dir(data_dir, default_workspace_path=default_ws)

    with TestClient(create_app(config=cfg)) as client:
        proj_a = client.post("/api/projects", json={"path": str(repo_a)}).json()
        proj_b = client.post("/api/projects", json={"path": str(repo_b)}).json()

        assert proj_a["is_pinned"] is False
        renamed = client.patch(
            f"/api/projects/{proj_a['id']}",
            json={"name": "  Core Backend App  ", "is_pinned": True},
        )
        assert renamed.status_code == 200
        body = renamed.json()
        assert body["name"] == "Core Backend App"
        assert body["is_pinned"] is True
        assert body["path"] == str(repo_a.resolve())
        assert repo_a.is_dir()

        bad_empty = client.patch(f"/api/projects/{proj_a['id']}", json={"name": "   "})
        assert bad_empty.status_code == 422
        assert bad_empty.json()["error"]["code"] == "INVALID_PROJECT_NAME"

        bad_long = client.patch(f"/api/projects/{proj_a['id']}", json={"name": "x" * 81})
        assert bad_long.status_code == 422

        missing = client.patch("/api/projects/doesnotexist", json={"name": "Other"})
        assert missing.status_code == 404

        listed = client.get("/api/projects").json()
        assert listed[0]["id"] == proj_a["id"]
        assert listed[0]["name"] == "Core Backend App"
        assert listed[0]["is_pinned"] is True
        assert listed[1]["id"] == proj_b["id"]

        # Unpinning moves project out of pinned-first priority when newer updates exist
        unpinned = client.patch(f"/api/projects/{proj_a['id']}", json={"is_pinned": False})
        assert unpinned.status_code == 200
        assert unpinned.json()["is_pinned"] is False

        client.patch(f"/api/projects/{proj_b['id']}", json={"is_pinned": True})

    # Re-open app from disk to confirm DB name survives workspace metadata sync
    with TestClient(create_app(config=cfg)) as client2:
        listed2 = client2.get("/api/projects").json()
        assert [p["id"] for p in listed2[:2]] == [proj_b["id"], proj_a["id"]]
        reloaded_a = next(p for p in listed2 if p["id"] == proj_a["id"])
        assert reloaded_a["name"] == "Core Backend App"
        assert repo_a.is_dir()


def test_session_rename_and_pin_sort_order_and_legacy_migration(tmp_path: Path) -> None:
    default_ws = tmp_path / "workspace"
    _init_git_repo(default_ws)
    data_dir = tmp_path / ".data"
    data_dir.mkdir(parents=True, exist_ok=True)
    db_path = data_dir / "sessions.db"

    # Seed pre-migration tables without is_pinned column
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, "
            "path TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)"
        )
        conn.execute(
            "CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, "
            "workspace_path TEXT NOT NULL, workspace_kind TEXT NOT NULL DEFAULT 'local', "
            "source_workspace_path TEXT, worktree_branch TEXT, worktree_base_commit TEXT, "
            "mode TEXT NOT NULL, status TEXT NOT NULL, pending_interrupt_json TEXT, "
            "created_at TEXT NOT NULL, updated_at TEXT NOT NULL)"
        )
        conn.execute(
            "INSERT INTO projects VALUES (?,?,?,?,?)",
            (
                "p1", "workspace", str(default_ws.resolve()),
                "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z",
            ),
        )
        conn.execute(
            "INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                "s1", "p1", "Older Session", str(default_ws.resolve()), "local",
                None, None, None, "ask", "idle", None,
                "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z",
            ),
        )
        conn.commit()

    cfg = AppConfig.for_data_dir(data_dir, default_workspace_path=default_ws)
    with TestClient(create_app(config=cfg)) as client:
        s2 = client.post(
            "/api/sessions", json={"project_id": "p1", "title": "Newer Session"}
        ).json()
        assert s2["is_pinned"] is False

        patched = client.patch(
            "/api/sessions/s1", json={"title": "  Pinned Legacy  ", "is_pinned": True}
        )
        assert patched.status_code == 200
        assert patched.json()["title"] == "Pinned Legacy"
        assert patched.json()["is_pinned"] is True

        bad = client.patch("/api/sessions/s1", json={"title": "   "})
        assert bad.status_code == 422
        assert bad.json()["error"]["code"] == "INVALID_SESSION_TITLE"

        bad_long = client.patch("/api/sessions/s1", json={"title": "t" * 121})
        assert bad_long.status_code == 422

        sessions = client.get("/api/sessions").json()
        assert [s["id"] for s in sessions] == ["s1", s2["id"]]
