"""Integration tests for GET /api/workspace/download endpoint."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from urllib.parse import quote

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from backend.app.domains.workspace.inspector import WorkspaceInspector
from backend.app.domains.workspace.router import router as workspace_router
from backend.app.shared.http import register_exception_handlers


def _build_workspace_app() -> FastAPI:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(workspace_router)
    app.state.container = SimpleNamespace(workspace_inspector=WorkspaceInspector())
    return app


@pytest.mark.asyncio
async def test_workspace_download_streams_binary_and_utf8_filename_and_blocks_escapes(
    tmp_path: Path,
) -> None:
    ws = tmp_path / "repo"
    (ws / "assets").mkdir(parents=True)
    png_bytes = b"\x89PNG\r\n\x1a\n\x00\xff\xfe\x01binary"
    (ws / "assets" / "설계도.bin").write_bytes(png_bytes)
    outside = tmp_path / "outside.txt"
    outside.write_text("SECRET", encoding="utf-8")

    app = _build_workspace_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        res = await client.get(
            "/api/workspace/download",
            params={"path": str(ws), "rel_path": "assets/설계도.bin"},
        )
        assert res.status_code == 200
        assert res.content == png_bytes
        assert res.headers.get("x-content-type-options") == "nosniff"
        disp = res.headers.get("content-disposition", "")
        assert "attachment" in disp
        assert quote("설계도.bin") in disp or "설계도.bin" in disp

        dir_res = await client.get(
            "/api/workspace/download",
            params={"path": str(ws), "rel_path": "assets"},
        )
        assert dir_res.status_code == 400

        escape_res = await client.get(
            "/api/workspace/download",
            params={"path": str(ws), "rel_path": "../outside.txt"},
        )
        assert escape_res.status_code == 403
