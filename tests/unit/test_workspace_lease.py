"""Unit tests for per-workspace async write lease registry."""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from backend.app.domains.agent.sandbox.workspace_lease import WorkspaceLeaseRegistry


@pytest.mark.asyncio
async def test_lease_reentry_and_nonblocking_conflict(tmp_path: Path) -> None:
    reg = WorkspaceLeaseRegistry()
    ws = tmp_path / "repo"
    ws.mkdir()

    assert reg.owner(ws) is None
    assert reg.try_acquire(ws, "sess-a") is None
    assert reg.try_acquire(ws / "." / "sub" / "..", "sess-a") is None
    assert reg.owner(ws) == "sess-a"

    assert reg.try_acquire(ws, "sess-b") == "sess-a"
    assert await reg.acquire(ws, "sess-a", timeout_s=0.1) is None

    await reg.release_session("sess-a")
    assert reg.owner(ws) is None
    assert reg.try_acquire(ws, "sess-b") is None


@pytest.mark.asyncio
async def test_lease_acquire_waits_then_succeeds_or_times_out(tmp_path: Path) -> None:
    reg = WorkspaceLeaseRegistry()
    ws = tmp_path / "repo"
    ws.mkdir()

    assert await reg.acquire(ws, "sess-a", timeout_s=1.0) is None
    blocker = await reg.acquire(ws, "sess-b", timeout_s=0.05)
    assert blocker == "sess-a"

    async def _release_soon() -> None:
        await asyncio.sleep(0.05)
        await reg.release_session("sess-a")

    rel_task = asyncio.create_task(_release_soon())
    acquired = await reg.acquire(ws, "sess-b", timeout_s=1.0)
    await rel_task
    assert acquired is None
    assert reg.owner(ws) == "sess-b"
