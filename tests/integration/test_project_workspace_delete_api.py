"""Integration tests for opt-in workspace/NAS folder deletion on project removal."""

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


def test_delete_project_preserves_workspace_by_default_and_deletes_when_requested(
    tmp_path: Path,
) -> None:
    default_ws = tmp_path / "default_ws"
    _init_git_repo(default_ws)
    nas_root = tmp_path / "nas_share"
    repo_keep = nas_root / "keep_app"
    repo_drop = nas_root / "drop_app"
    _init_git_repo(repo_keep)
    _init_git_repo(repo_drop)
    ro_file = repo_drop / ".git" / "objects" / "pack" / "readonly.idx"
    ro_file.parent.mkdir(parents=True, exist_ok=True)
    ro_file.write_bytes(b"pack")
    ro_file.chmod(0o444)

    cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=default_ws)
    app = create_app(config=cfg)

    with TestClient(app) as client:
        p_keep = client.post("/api/projects", json={"path": str(repo_keep)}).json()
        p_drop = client.post("/api/projects", json={"path": str(repo_drop)}).json()

        # Default delete removes DB/memory but preserves workspace on disk
        res_keep = client.delete(f"/api/projects/{p_keep['id']}")
        assert res_keep.status_code == 204
        assert repo_keep.is_dir()

        # Explicit delete_workspace=true removes DB/memory and workspace tree (incl. read-only git)
        res_drop = client.delete(f"/api/projects/{p_drop['id']}?delete_workspace=true")
        assert res_drop.status_code == 204
        assert not repo_drop.exists()
        assert client.get(f"/api/projects/{p_drop['id']}/memory").status_code == 404


def test_delete_project_with_missing_folder_on_disk_still_succeeds(tmp_path: Path) -> None:
    default_ws = tmp_path / "default_ws"
    _init_git_repo(default_ws)
    gone_ws = tmp_path / "nas_share" / "already_gone"
    gone_ws.mkdir(parents=True)

    cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=default_ws)
    app = create_app(config=cfg)

    with TestClient(app) as client:
        proj = client.post("/api/projects", json={"path": str(gone_ws)}).json()
        gone_ws.rmdir()

        res = client.delete(f"/api/projects/{proj['id']}?delete_workspace=true")
        assert res.status_code == 204
        remaining_ids = {p["id"] for p in client.get("/api/projects").json()}
        assert proj["id"] not in remaining_ids


def test_delete_project_blocks_protected_paths_symlinks_and_nested_projects(
    tmp_path: Path,
) -> None:
    default_ws = tmp_path / "default_ws"
    _init_git_repo(default_ws)
    parent_ws = tmp_path / "nas_parent"
    child_ws = parent_ws / "child_app"
    real_ws = tmp_path / "real_target"
    sym_ws = tmp_path / "symlink_target"
    _init_git_repo(child_ws)
    _init_git_repo(real_ws)
    sym_ws.symlink_to(real_ws)

    data_dir = tmp_path / ".data"
    cfg = AppConfig.for_data_dir(data_dir, default_workspace_path=default_ws)
    app = create_app(config=cfg)

    with TestClient(app) as client:
        # 1. Protected default_workspace_path cannot have its directory deleted
        default_proj = client.post("/api/projects", json={"path": str(default_ws)}).json()
        res_def = client.delete(f"/api/projects/{default_proj['id']}?delete_workspace=true")
        assert res_def.status_code == 400
        assert res_def.json()["error"]["code"] == "WORKSPACE_DELETE_FORBIDDEN"
        assert default_ws.is_dir()

        # 2. Protected data_dir cannot be deleted even if registered
        data_proj = client.post("/api/projects", json={"path": str(data_dir)}).json()
        res_data = client.delete(f"/api/projects/{data_proj['id']}?delete_workspace=true")
        assert res_data.status_code == 400
        assert res_data.json()["error"]["code"] == "WORKSPACE_DELETE_FORBIDDEN"
        assert data_dir.is_dir()

        # 3. Parent directory containing another registered project returns 409 WORKSPACE_IN_USE
        parent_proj = client.post("/api/projects", json={"path": str(parent_ws)}).json()
        _child_proj = client.post("/api/projects", json={"path": str(child_ws)}).json()
        res_parent = client.delete(f"/api/projects/{parent_proj['id']}?delete_workspace=true")
        assert res_parent.status_code == 409
        assert res_parent.json()["error"]["code"] == "WORKSPACE_IN_USE"
        assert child_ws.is_dir()

        # 4. Symlinked project path stored in DB is refused without deleting real_target
        sym_proj = client.post("/api/projects", json={"path": str(real_ws)}).json()
        with sqlite3.connect(cfg.sqlite_path) as conn:
            conn.execute(
                "UPDATE projects SET path = ? WHERE id = ?",
                (str(sym_ws), sym_proj["id"]),
            )
            conn.commit()
        res_sym = client.delete(f"/api/projects/{sym_proj['id']}?delete_workspace=true")
        assert res_sym.status_code == 400
        assert res_sym.json()["error"]["code"] == "WORKSPACE_DELETE_FORBIDDEN"
        assert real_ws.is_dir()


def test_delete_project_cleans_up_worktree_dirs_and_branches(tmp_path: Path) -> None:
    default_ws = tmp_path / "default_ws"
    _init_git_repo(default_ws)
    repo = tmp_path / "wt_repo"
    _init_git_repo(repo)

    cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=default_ws)
    app = create_app(config=cfg)

    with TestClient(app) as client:
        proj = client.post("/api/projects", json={"path": str(repo)}).json()
        s_clean = client.post(
            "/api/sessions", json={"project_id": proj["id"], "mode": "auto"}
        ).json()
        wt_clean = client.post(f"/api/sessions/{s_clean['id']}/worktree").json()
        wt_clean_dir = Path(wt_clean["workspace_path"])
        assert wt_clean_dir.is_dir()

        s_dirty = client.post(
            "/api/sessions", json={"project_id": proj["id"], "mode": "auto"}
        ).json()
        wt_dirty = client.post(f"/api/sessions/{s_dirty['id']}/worktree").json()
        wt_dirty_dir = Path(wt_dirty["workspace_path"])
        (wt_dirty_dir / "unmerged.py").write_text("X = 1\n", encoding="utf-8")

        res_del = client.delete(f"/api/projects/{proj['id']}?delete_workspace=true")
        assert res_del.status_code == 204
        assert not repo.exists()
        assert not wt_clean_dir.exists()
        assert not wt_dirty_dir.exists()

        # Re-check clean worktree removal without deleting workspace keeps source branches clean
        repo_keep = tmp_path / "wt_repo_keep"
        _init_git_repo(repo_keep)
        proj_k = client.post("/api/projects", json={"path": str(repo_keep)}).json()
        s_k = client.post("/api/sessions", json={"project_id": proj_k["id"], "mode": "auto"}).json()
        wt_k = client.post(f"/api/sessions/{s_k['id']}/worktree").json()
        wt_k_dir = Path(wt_k["workspace_path"])
        res_k = client.delete(f"/api/projects/{proj_k['id']}")
        assert res_k.status_code == 204
        assert repo_keep.is_dir()
        assert not wt_k_dir.exists()
        branches = subprocess.run(
            ["git", "branch", "--list", "worktree-*"],
            cwd=repo_keep,
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()
        assert branches == ""
