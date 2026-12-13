"""Unit tests for WorkspaceInspector.list_mention_paths, mention_context, and attachments."""

from __future__ import annotations

import asyncio
import subprocess
from pathlib import Path

import pytest

from backend.app.domains.sessions.attachments import (
    MAX_ATTACHMENT_BYTES,
    SessionAttachmentStore,
)
from backend.app.domains.sessions.mention_context import build_mention_context
from backend.app.domains.workspace.inspector import WorkspaceInspector
from backend.app.shared.errors import DomainError

_PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 24
_JPEG_BYTES = b"\xff\xd8\xff\xe0" + b"\x00" * 16
_GIF_BYTES = b"GIF89a" + b"\x00" * 16
_WEBP_BYTES = b"RIFF\x10\x00\x00\x00WEBP" + b"\x00" * 16


def test_list_mention_paths_ranks_git_and_non_git_entries(tmp_path: Path) -> None:
    inspector = WorkspaceInspector()

    git_ws = tmp_path / "git-repo"
    git_ws.mkdir()
    subprocess.run(["git", "init"], cwd=git_ws, check=True, capture_output=True)
    subprocess.run(
        ["git", "config", "user.email", "test@example.com"],
        cwd=git_ws,
        check=True,
        capture_output=True,
    )
    subprocess.run(
        ["git", "config", "user.name", "Test"],
        cwd=git_ws,
        check=True,
        capture_output=True,
    )
    (git_ws / "src" / "auth").mkdir(parents=True)
    (git_ws / "src" / "auth" / "service.py").write_text("print('ok')\n", encoding="utf-8")
    (git_ws / "src" / "user_helper.py").write_text("x = 1\n", encoding="utf-8")
    (git_ws / "README.md").write_text("# readme\n", encoding="utf-8")
    (git_ws / "node_modules").mkdir()
    (git_ws / "node_modules" / "skip.js").write_text("ignored\n", encoding="utf-8")
    subprocess.run(["git", "add", "src/auth/service.py", "README.md"], cwd=git_ws, check=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=git_ws, check=True, capture_output=True)

    # Empty query lists top-level entries cleanly without node_modules or .git
    top_entries = asyncio.run(inspector.list_mention_paths(str(git_ws), query="", limit=20))
    paths = [e.path for e in top_entries]
    assert "src" in paths
    assert "README.md" in paths
    assert "src/user_helper.py" in paths  # untracked but non-ignored is included
    assert all("node_modules" not in p and ".git" not in p for p in paths)

    # Prefix match ranks basename match first
    svc_entries = asyncio.run(inspector.list_mention_paths(str(git_ws), query="serv", limit=10))
    assert svc_entries[0].path == "src/auth/service.py"
    assert svc_entries[0].kind == "file"
    assert svc_entries[0].size_bytes == len("print('ok')\n")

    # Non-Git fallback also discovers and ranks cleanly
    plain_ws = tmp_path / "plain-dir"
    (plain_ws / "app").mkdir(parents=True)
    (plain_ws / "app" / "button_store.ts").write_text("export const x = 1;\n", encoding="utf-8")
    subseq_hits = asyncio.run(inspector.list_mention_paths(str(plain_ws), query="bts", limit=10))
    assert any(h.path == "app/button_store.ts" for h in subseq_hits)


def test_build_mention_context_enforces_confinement_sizes_and_modes(tmp_path: Path) -> None:
    ws = tmp_path / "ws"
    (ws / "src").mkdir(parents=True)
    (ws / "src" / "small.py").write_text("def hello():\n    return 'world'\n", encoding="utf-8")
    large_lines = "\n".join(f"line_{i} = {i}" for i in range(1, 2000))
    (ws / "src" / "large.py").write_text(large_lines, encoding="utf-8")
    (ws / "src" / "blob.bin").write_bytes(b"\x00\x01\x02binary")
    outside = tmp_path / "secret.txt"
    outside.write_text("SECRET_DO_NOT_READ", encoding="utf-8")

    accepted, rendered = build_mention_context(
        ws,
        [
            "src/small.py",
            "src/large.py",
            "src/blob.bin",
            "src",
            "../secret.txt",
            "src/missing.py",
            "src/small.py",  # duplicate
        ],
    )
    assert accepted == ["src/small.py", "src/large.py", "src/blob.bin", "src"]
    assert "SECRET_DO_NOT_READ" not in rendered
    assert '<referenced_file path="src/small.py" mode="full">' in rendered
    assert "return 'world'" in rendered
    assert '<referenced_file path="src/large.py" mode="preview"' in rendered
    assert "line_60 = 60" in rendered
    assert "line_61 = 61" not in rendered
    assert "[truncated — use read_file with offset/limit for full content]" in rendered
    assert '<referenced_file path="src/blob.bin" mode="binary"' in rendered
    assert '<referenced_dir path="src">' in rendered


def test_session_attachment_store_validates_magic_bytes_limits_copy_and_cleanup(
    tmp_path: Path,
) -> None:
    store = SessionAttachmentStore(tmp_path / "attachments")

    # Supports all 4 allowed image formats
    png = store.save_upload("s1", "../../evil/pic.png", _PNG_BYTES)
    jpg = store.save_upload("s1", "photo.jpg", _JPEG_BYTES)
    gif = store.save_upload("s1", "anim.gif", _GIF_BYTES)
    webp = store.save_upload("s1", "shot.webp", _WEBP_BYTES)
    assert png.filename == "pic.png"
    assert png.mime_type == "image/png"
    assert jpg.mime_type == "image/jpeg"
    assert gif.mime_type == "image/gif"
    assert webp.mime_type == "image/webp"

    blob_path, resolved_mime = store.resolve_attachment("s1", png.id)
    assert blob_path.is_file()
    assert resolved_mime == "image/png"

    records, data_urls = store.load_attachments_for_prompt("s1", [png.id, jpg.id])
    assert [r.id for r in records] == [png.id, jpg.id]
    assert data_urls[0].startswith("data:image/png;base64,")

    # Spoofed extension / bad magic -> 415
    with pytest.raises(DomainError) as bad_type:
        store.save_upload("s1", "fake.png", b"not really an image")
    assert bad_type.value.status_code == 415

    # Empty -> 400
    with pytest.raises(DomainError) as empty_err:
        store.save_upload("s1", "empty.png", b"")
    assert empty_err.value.status_code == 400

    # Oversized -> 413
    with pytest.raises(DomainError) as big_err:
        store.save_upload("s1", "huge.png", _PNG_BYTES + b"x" * MAX_ATTACHMENT_BYTES)
    assert big_err.value.status_code == 413

    # > 4 attachments per prompt -> 400
    p5 = store.save_upload("s1", "five.png", _PNG_BYTES)
    with pytest.raises(DomainError) as too_many:
        store.load_attachments_for_prompt("s1", [png.id, jpg.id, gif.id, webp.id, p5.id])
    assert too_many.value.status_code == 400

    # Fork copy clones blobs and rewrites URL
    copied = store.copy_session_attachments("s1", "s2", [png])
    assert len(copied) == 1
    assert copied[0].url == f"/api/sessions/s2/attachments/{png.id}"
    assert store.resolve_attachment("s2", png.id)[0].is_file()

    # Delete cleanup removes s1 without touching s2
    store.delete_session_attachments("s1")
    with pytest.raises(DomainError) as gone:
        store.resolve_attachment("s1", png.id)
    assert gone.value.status_code == 404
    assert store.resolve_attachment("s2", png.id)[0].is_file()


def test_session_attachment_store_handles_unified_text_uploads_and_rejects_binary_text(
    tmp_path: Path,
) -> None:
    store = SessionAttachmentStore(tmp_path / "attachments")

    png = store.save_upload("s-mix", "screen.png", _PNG_BYTES)
    md = store.save_upload("s-mix", "notes.md", b"# Design\nCheck auth edge cases.\n")
    py = store.save_upload("s-mix", "script.py", b"def run():\n    return 42\n")
    assert png.kind == "image"
    assert md.kind == "text"
    assert md.mime_type == "text/plain"
    assert py.kind == "text"

    records, image_urls, text_ctx = store.load_attachments_bundle(
        "s-mix", [png.id, md.id, py.id]
    )
    assert [r.kind for r in records] == ["image", "text", "text"]
    assert len(image_urls) == 1
    assert '<attached_file name="notes.md">' in text_ctx
    assert "Check auth edge cases." in text_ctx
    assert '<attached_file name="script.py">' in text_ctx

    with pytest.raises(DomainError) as bin_err:
        store.save_upload("s-mix", "corrupt.txt", b"\x00\x01\x02\x03")
    assert bin_err.value.status_code == 415

    with pytest.raises(DomainError) as ext_err:
        store.save_upload("s-mix", "archive.zip", b"PK\x03\x04")
    assert ext_err.value.status_code == 415
