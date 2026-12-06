"""Integration tests for Git worktree session lifecycle, .worktreeinclude, and cleanup."""

from __future__ import annotations

import subprocess
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app.main import create_app
from backend.app.shared.config import AppConfig
from tests.integration.test_streaming_and_hitl import (
    ScriptedReasoningChatModel,
    ScriptedTurn,
    _FakeModelFactory,
)


def _init_git_repo(repo: Path) -> None:
    repo.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "dev@example.com"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.name", "Dev"], cwd=repo, check=True)
    (repo / "README.md").write_text("# Root\n", encoding="utf-8")
    (repo / ".gitignore").write_text(".env\n", encoding="utf-8")
    (repo / ".worktreeinclude").write_text("# Keep untracked env files\n\n.env\n", encoding="utf-8")
    (repo / ".env").write_text("LOCAL_ONLY=1\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)


def test_worktree_lifecycle_errors_and_keep_remove_cleanup(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    _init_git_repo(repo)
    plain_dir = tmp_path / "not-git"
    plain_dir.mkdir()

    cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=repo)
    model = ScriptedReasoningChatModel(turns=[ScriptedTurn(content="Answered cleanly.")])
    app = create_app(config=cfg, model_factory=_FakeModelFactory(model))

    with TestClient(app) as client:
        # 1. Non-git folder rejects worktree conversion cleanly
        plain_sess = client.post(
            "/api/sessions", json={"workspace_path": str(plain_dir), "mode": "ask"}
        ).json()
        bad_res = client.post(f"/api/sessions/{plain_sess['id']}/worktree")
        assert bad_res.status_code == 400
        assert bad_res.json()["error"]["code"] == "WORKTREE_UNSUPPORTED"

        # 2. Empty git session switches Local <-> Worktree and copies .env from .worktreeinclude
        s1 = client.post("/api/sessions", json={"workspace_path": str(repo), "mode": "auto"}).json()
        en1 = client.post(f"/api/sessions/{s1['id']}/worktree")
        assert en1.status_code == 200
        s1_wt = en1.json()
        wt1_path = Path(s1_wt["workspace_path"])
        assert s1_wt["workspace_kind"] == "worktree"
        assert s1_wt["worktree_branch"] == f"worktree-{s1['id'][:8]}"
        assert wt1_path == (cfg.worktrees_root / s1["id"]).resolve()
        assert (wt1_path / ".env").read_text(encoding="utf-8") == "LOCAL_ONLY=1\n"

        # Switching back to Local removes the unused worktree and branch
        dis1 = client.delete(f"/api/sessions/{s1['id']}/worktree")
        assert dis1.status_code == 200
        assert dis1.json()["workspace_kind"] == "local"
        assert dis1.json()["workspace_path"] == str(repo.resolve())
        assert not wt1_path.exists()

        # Re-enable and delete while clean -> automatically cleaned up
        en1_again = client.post(f"/api/sessions/{s1['id']}/worktree").json()
        assert Path(en1_again["workspace_path"]).is_dir()
        del_clean = client.delete(f"/api/sessions/{s1['id']}")
        assert del_clean.status_code == 204
        assert not Path(en1_again["workspace_path"]).exists()

        # 3. Non-empty session cannot switch to worktree (409 SESSION_NOT_EMPTY)
        s_chat = client.post(
            "/api/sessions", json={"workspace_path": str(repo), "mode": "ask"}
        ).json()
        client.post(
            f"/api/sessions/{s_chat['id']}/messages/stream",
            json={"content": "hello", "mode": "ask"},
            headers={
                "X-LLM-Base-Url": "http://localhost:8001/v1",
                "X-LLM-Model": "mock",
                "X-LLM-Api-Key": "sk-test",
            },
        )
        non_empty = client.post(f"/api/sessions/{s_chat['id']}/worktree")
        assert non_empty.status_code == 409
        assert non_empty.json()["error"]["code"] == "SESSION_NOT_EMPTY"

        # 4. Dirty worktree delete returns 409 WORKTREE_HAS_CHANGES, then honors keep vs remove
        s_keep = client.post(
            "/api/sessions", json={"workspace_path": str(repo), "mode": "auto"}
        ).json()
        s_keep_wt = client.post(f"/api/sessions/{s_keep['id']}/worktree").json()
        wt_keep_path = Path(s_keep_wt["workspace_path"])
        (wt_keep_path / "feature.py").write_text("KEEP = True\n", encoding="utf-8")

        blocked = client.delete(f"/api/sessions/{s_keep['id']}")
        assert blocked.status_code == 409
        err_body = blocked.json()["error"]
        assert err_body["code"] == "WORKTREE_HAS_CHANGES"
        assert err_body["details"]["changed_files"] == 1

        kept = client.delete(f"/api/sessions/{s_keep['id']}?worktree=keep")
        assert kept.status_code == 204
        assert wt_keep_path.is_dir()

        s_rm = client.post(
            "/api/sessions", json={"workspace_path": str(repo), "mode": "auto"}
        ).json()
        s_rm_wt = client.post(f"/api/sessions/{s_rm['id']}/worktree").json()
        wt_rm_path = Path(s_rm_wt["workspace_path"])
        (wt_rm_path / "discard.py").write_text("DROP = True\n", encoding="utf-8")
        subprocess.run(["git", "add", "."], cwd=wt_rm_path, check=True)
        subprocess.run(["git", "commit", "-m", "work"], cwd=wt_rm_path, check=True)

        removed = client.delete(f"/api/sessions/{s_rm['id']}?worktree=remove")
        assert removed.status_code == 204
        assert not wt_rm_path.exists()
        branches = subprocess.run(
            ["git", "branch", "--list", s_rm_wt["worktree_branch"]],
            cwd=repo,
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        assert branches.strip() == ""
