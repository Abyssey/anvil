"""Offline tests for /api/workspace/search (native git grep + non-git fallback)."""

from __future__ import annotations

import subprocess
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app.main import create_app
from backend.app.shared.config import AppConfig


def _init_repo(repo: Path) -> None:
    repo.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "dev@example.com"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.name", "Dev"], cwd=repo, check=True)
    (repo / ".gitignore").write_text("ignored.txt\n", encoding="utf-8")
    (repo / "src").mkdir()
    (repo / "src" / "search_target.py").write_text(
        "def compute_score(x: int) -> int:\n    return x * 2  # --special-token\n",
        encoding="utf-8",
    )
    (repo / "src" / "bin.dat").write_bytes(b"\x00\x01compute_score\x00\x02")
    (repo / "ignored.txt").write_text("compute_score should be ignored\n", encoding="utf-8")
    subprocess.run(["git", "add", ".gitignore", "src"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)
    # Add an untracked non-ignored file too
    (repo / "notes.md").write_text("Remember compute_score() in docs.\n", encoding="utf-8")


def test_workspace_search_git_repo_and_non_git_fallback(tmp_path: Path) -> None:
    repo = tmp_path / "git-repo"
    _init_repo(repo)
    plain = tmp_path / "plain-dir"
    plain.mkdir()
    (plain / "app.ts").write_text("export const GREETING = 'hello_world';\n", encoding="utf-8")
    (plain / "node_modules").mkdir()
    (plain / "node_modules" / "skip.js").write_text("hello_world\n", encoding="utf-8")
    (plain / "blob.bin").write_bytes(b"\x00hello_world\x00")

    cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=repo)
    app = create_app(config=cfg)

    with TestClient(app) as client:
        # 1. Git repo search finds filename + tracked/untracked content, skips gitignore & binary
        r1 = client.get("/api/workspace/search", params={"path": str(repo), "q": "compute_score"})
        assert r1.status_code == 200
        matches = r1.json()["matches"]
        content_paths = {m["path"] for m in matches if m["kind"] == "content"}
        assert "src/search_target.py" in content_paths
        assert "notes.md" in content_paths
        assert "ignored.txt" not in content_paths
        assert "src/bin.dat" not in content_paths

        # 2. Leading hyphen query is safe (no git option injection)
        r2 = client.get("/api/workspace/search", params={"path": str(repo), "q": "--special-token"})
        assert r2.status_code == 200
        assert any(
            m["path"] == "src/search_target.py" and m["line"] == 2
            for m in r2.json()["matches"]
        )

        # 3. Filename match finds search_target.py
        r3 = client.get("/api/workspace/search", params={"path": str(repo), "q": "search_target"})
        assert r3.status_code == 200
        assert any(
            m["kind"] == "file" and m["path"] == "src/search_target.py"
            for m in r3.json()["matches"]
        )

        # 4. Non-git directory fallback skips node_modules and binary files
        r4 = client.get("/api/workspace/search", params={"path": str(plain), "q": "hello_world"})
        assert r4.status_code == 200
        plain_paths = {m["path"] for m in r4.json()["matches"]}
        assert "app.ts" in plain_paths
        assert "node_modules/skip.js" not in plain_paths
        assert "blob.bin" not in plain_paths
