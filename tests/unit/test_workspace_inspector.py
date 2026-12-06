"""Unit tests for WorkspaceInspector path confinement, tree listing, and git diff parsing."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from backend.app.domains.workspace.inspector import WorkspaceInspector
from backend.app.shared.errors import DomainError, InvalidWorkspaceError, PathEscapeError


def _init_git_repo(repo_dir: Path) -> None:
    subprocess.run(["git", "init"], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(
        ["git", "config", "user.email", "test@example.com"],
        cwd=repo_dir,
        check=True,
        capture_output=True,
    )
    subprocess.run(
        ["git", "config", "user.name", "Test User"],
        cwd=repo_dir,
        check=True,
        capture_output=True,
    )
    (repo_dir / "src").mkdir()
    (repo_dir / "src" / "app.py").write_text("line1\nline2\nline3\n", encoding="utf-8")
    (repo_dir / ".venv").mkdir()
    (repo_dir / ".venv" / "ignored.py").write_text("x = 1\n", encoding="utf-8")
    subprocess.run(["git", "add", "src/app.py"], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo_dir, check=True, capture_output=True)


@pytest.mark.asyncio
async def test_validate_workspace_and_list_tree(tmp_path: Path) -> None:
    _init_git_repo(tmp_path)
    inspector = WorkspaceInspector()

    info = await inspector.validate_workspace(str(tmp_path))
    assert info.path == str(tmp_path.resolve())
    assert info.is_git_repo is True
    assert info.branch != ""

    with pytest.raises(InvalidWorkspaceError):
        await inspector.validate_workspace(str(tmp_path / "does_not_exist"))

    nodes = await inspector.list_tree(str(tmp_path), max_depth=3)
    names = {node.name for node in nodes}
    assert "src" in names
    assert ".venv" not in names
    assert ".git" not in names


@pytest.mark.asyncio
async def test_read_file_confinement_and_diff_hunks(tmp_path: Path) -> None:
    _init_git_repo(tmp_path)
    outside = tmp_path.parent / "outside_secret.txt"
    outside.write_text("secret", encoding="utf-8")
    inspector = WorkspaceInspector()

    preview = await inspector.read_file(str(tmp_path), "src/app.py")
    assert "line1" in preview.content
    assert preview.is_binary is False

    with pytest.raises(PathEscapeError):
        await inspector.read_file(str(tmp_path), "../outside_secret.txt")

    # Mutate tracked file + add untracked file + add untracked file in new subdirectory
    (tmp_path / "src" / "app.py").write_text("line1\nline2_changed\nline3\n", encoding="utf-8")
    (tmp_path / "README.md").write_text("# New Doc\n", encoding="utf-8")
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs" / "ONBOARDING.md").write_text("# Onboarding\n", encoding="utf-8")

    diff_result = await inspector.get_diff(str(tmp_path))
    paths = {f.path: f for f in diff_result.files}
    assert "src/app.py" in paths
    assert len(paths["src/app.py"].hunks) >= 1
    assert "README.md" in paths
    assert paths["README.md"].status == "untracked"
    assert "docs/ONBOARDING.md" in paths
    assert "docs/" not in paths
    assert "# Onboarding" in (paths["docs/ONBOARDING.md"].preview_content or "")


@pytest.mark.asyncio
async def test_browse_directories_lists_subdirs_skips_hidden_and_detects_git(
    tmp_path: Path,
) -> None:
    repo_a = tmp_path / "repo_a"
    repo_a.mkdir()
    _init_git_repo(repo_a)
    (tmp_path / "plain_dir").mkdir()
    (tmp_path / ".hidden_dir").mkdir()
    (tmp_path / "node_modules").mkdir()
    (tmp_path / "notes.txt").write_text("hi", encoding="utf-8")

    inspector = WorkspaceInspector()
    result = await inspector.browse_directories(str(tmp_path))

    assert result.current_path == str(tmp_path.resolve())
    assert result.parent_path == str(tmp_path.resolve().parent)
    names = [d.name for d in result.directories]
    assert names == ["plain_dir", "repo_a"]
    by_name = {d.name: d for d in result.directories}
    assert by_name["repo_a"].is_git_repo is True
    assert by_name["plain_dir"].is_git_repo is False


@pytest.mark.asyncio
async def test_create_directory_creates_child_and_rejects_traversal_or_file_conflict(
    tmp_path: Path,
) -> None:
    inspector = WorkspaceInspector()
    (tmp_path / "occupied.txt").write_text("file", encoding="utf-8")

    created = await inspector.create_directory(str(tmp_path), "my-new-project")
    expected = (tmp_path / "my-new-project").resolve()
    assert expected.is_dir()
    assert created.path == str(expected)
    assert created.name == "my-new-project"
    assert created.is_git_repo is False

    # Idempotent if directory already exists
    again = await inspector.create_directory(str(tmp_path), "my-new-project")
    assert again.path == str(expected)

    # Reject empty, '.', '..', or path separators
    for invalid_name in ("", "   ", ".", "..", "../escape", "nested/sub", "back\\slash"):
        with pytest.raises(DomainError):
            await inspector.create_directory(str(tmp_path), invalid_name)

    # Reject conflict with existing regular file
    with pytest.raises(DomainError) as exc_info:
        await inspector.create_directory(str(tmp_path), "occupied.txt")
    assert exc_info.value.status_code == 409


@pytest.mark.asyncio
async def test_get_diff_handles_unborn_head_staged_and_preserves_porcelain_leading_space(
    tmp_path: Path,
) -> None:
    inspector = WorkspaceInspector()

    # 1. Unborn HEAD (fresh `git init` with 0 commits) includes staged + untracked files
    fresh = tmp_path / "fresh_repo"
    fresh.mkdir()
    subprocess.run(["git", "init"], cwd=fresh, check=True, capture_output=True)
    (fresh / "staged.py").write_text("x = 1\n", encoding="utf-8")
    subprocess.run(["git", "add", "staged.py"], cwd=fresh, check=True, capture_output=True)
    (fresh / "untracked.py").write_text("y = 2\n", encoding="utf-8")

    unborn_diff = await inspector.get_diff(str(fresh))
    by_path = {f.path: f for f in unborn_diff.files}
    assert unborn_diff.git_head == ""
    assert "staged.py" in by_path
    assert by_path["staged.py"].status == "added"
    assert len(by_path["staged.py"].hunks) == 1
    assert "untracked.py" in by_path
    assert by_path["untracked.py"].status == "untracked"

    # 2. Existing HEAD: modified file + untracked file doesn't corrupt first status entry `' M ...'`
    committed = tmp_path / "committed_repo"
    committed.mkdir()
    _init_git_repo(committed)
    (committed / "src" / "app.py").write_text("line1\nline2_mod\nline3\n", encoding="utf-8")
    (committed / "notes.md").write_text("# Note\n", encoding="utf-8")

    committed_diff = await inspector.get_diff(str(committed))
    committed_paths = {f.path: f for f in committed_diff.files}
    assert committed_paths["src/app.py"].status == "modified"
    assert committed_paths["notes.md"].status == "untracked"
    assert "line2_mod" in "\n".join(committed_paths["src/app.py"].hunks[0].lines)


@pytest.mark.asyncio
async def test_resolve_download_file_validates_files_and_blocks_escapes(tmp_path: Path) -> None:
    inspector = WorkspaceInspector()
    ws = tmp_path / "ws"
    (ws / "sub").mkdir(parents=True)
    text_file = ws / "sub" / "notes.md"
    text_file.write_text("# Hello\n", encoding="utf-8")
    bin_file = ws / "sub" / "image.bin"
    bin_file.write_bytes(b"\x89PNG\r\n\x1a\n\x00\x01\x02")
    outside = tmp_path / "secret.txt"
    outside.write_text("TOP_SECRET", encoding="utf-8")
    symlink = ws / "leak.txt"
    symlink.symlink_to(outside)

    assert await inspector.resolve_download_file(str(ws), "sub/notes.md") == text_file.resolve()
    assert await inspector.resolve_download_file(str(ws), "sub/image.bin") == bin_file.resolve()

    with pytest.raises(InvalidWorkspaceError):
        await inspector.resolve_download_file(str(ws), "sub")
    with pytest.raises(InvalidWorkspaceError):
        await inspector.resolve_download_file(str(ws), "sub/missing.txt")
    with pytest.raises(PathEscapeError):
        await inspector.resolve_download_file(str(ws), "../secret.txt")
    with pytest.raises(PathEscapeError):
        await inspector.resolve_download_file(str(ws), "leak.txt")


@pytest.mark.asyncio
async def test_workspace_file_crud_confinement_git_protection_and_lease_conflict(
    tmp_path: Path,
) -> None:
    ws = tmp_path / "crud_repo"
    ws.mkdir()
    _init_git_repo(ws)

    busy = False

    def _check_busy(path: str) -> None:
        if busy:
            raise DomainError("busy", status_code=409, code="WORKSPACE_BUSY")

    inspector = WorkspaceInspector(assert_workspace_writable=_check_busy)

    # Create folder + create file + edit file
    folder = await inspector.create_folder(str(ws), "docs/notes")
    assert folder.is_dir is True
    assert (ws / "docs" / "notes").is_dir()

    created = await inspector.write_file(
        str(ws), "docs/notes/todo.md", "# Todo\n", create_only=True
    )
    assert created.path == "docs/notes/todo.md"
    assert created.content == "# Todo\n"

    # Duplicate create_only fails with 409 PATH_CONFLICT; edit succeeds
    with pytest.raises(DomainError) as exc_dup:
        await inspector.write_file(str(ws), "docs/notes/todo.md", "dup", create_only=True)
    assert exc_dup.value.status_code == 409

    updated = await inspector.write_file(str(ws), "docs/notes/todo.md", "# Todo\n- Item 1\n")
    assert "- Item 1" in updated.content

    # Move / rename file & reject moving folder into itself
    src_n, dst_n = await inspector.move_entry(str(ws), "docs/notes/todo.md", "docs/done.md")
    assert (src_n, dst_n) == ("docs/notes/todo.md", "docs/done.md")
    assert not (ws / "docs" / "notes" / "todo.md").exists()
    assert (ws / "docs" / "done.md").read_text(encoding="utf-8") == "# Todo\n- Item 1\n"

    with pytest.raises(DomainError) as exc_self:
        await inspector.move_entry(str(ws), "docs", "docs/notes/sub")
    assert exc_self.value.status_code == 400

    # Protect .git internals and reject path escapes
    with pytest.raises(DomainError) as exc_git:
        await inspector.write_file(str(ws), ".git/HEAD", "ref: refs/heads/evil")
    assert exc_git.value.status_code == 403

    with pytest.raises(PathEscapeError):
        await inspector.delete_entry(str(ws), "../outside.txt")

    # Delete file and recursive folder
    await inspector.delete_entry(str(ws), "docs/done.md")
    assert not (ws / "docs" / "done.md").exists()
    await inspector.delete_entry(str(ws), "docs")
    assert not (ws / "docs").exists()

    # Active agent lease raises 409 WORKSPACE_BUSY across mutating operations
    busy = True
    with pytest.raises(DomainError) as exc_busy:
        await inspector.write_file(str(ws), "blocked.txt", "hi")
    assert exc_busy.value.code == "WORKSPACE_BUSY"


@pytest.mark.asyncio
async def test_workspace_crud_http_routes_and_agent_lease_conflict(tmp_path: Path) -> None:
    from httpx import ASGITransport, AsyncClient

    from backend.app.main import create_app
    from backend.app.shared.config import AppConfig

    ws = tmp_path / "api_repo"
    ws.mkdir()
    _init_git_repo(ws)
    cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=ws)
    app = create_app(config=cfg)

    async with app.router.lifespan_context(app):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            f_res = await client.post(
                "/api/workspace/folder", json={"path": str(ws), "rel_path": "docs"}
            )
            assert f_res.status_code == 201

            w_res = await client.put(
                "/api/workspace/file",
                json={
                    "path": str(ws),
                    "rel_path": "docs/guide.md",
                    "content": "# V1\n",
                    "create_only": True,
                },
            )
            assert w_res.status_code == 200
            assert w_res.json()["path"] == "docs/guide.md"

            m_res = await client.post(
                "/api/workspace/move",
                json={"path": str(ws), "src_path": "docs/guide.md", "dst_path": "docs/readme.md"},
            )
            assert m_res.status_code == 200
            assert m_res.json() == {"src_path": "docs/guide.md", "dst_path": "docs/readme.md"}

            # Active agent lease on workspace blocks drawer edits with 409 WORKSPACE_BUSY
            harness = app.state.container.harness
            assert harness.try_acquire_workspace(ws, "agent-sess-1") is None
            try:
                busy_res = await client.put(
                    "/api/workspace/file",
                    json={"path": str(ws), "rel_path": "docs/readme.md", "content": "conflict"},
                )
                assert busy_res.status_code == 409
                assert busy_res.json()["error"]["code"] == "WORKSPACE_BUSY"
            finally:
                await harness.release_workspace("agent-sess-1")

            d_res = await client.delete(
                "/api/workspace/file",
                params={"path": str(ws), "rel_path": "docs/readme.md"},
            )
            assert d_res.status_code == 204
            assert not (ws / "docs" / "readme.md").exists()
