"""Unit tests for WorkspaceWriteGuardMiddleware and strict FileReadTracker."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from langchain_core.messages import ToolMessage
from langgraph.errors import GraphBubbleUp

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.middleware.workspace_write_guard import (
    WorkspaceWriteGuardMiddleware,
)
from backend.app.domains.agent.sandbox.file_read_state import FileReadTracker
from backend.app.domains.agent.sandbox.shell_guard import ShellGuard
from backend.app.domains.agent.sandbox.workspace_lease import WorkspaceLeaseRegistry


def _req(tool_name: str, args: dict[str, Any], tc_id: str = "tc-1") -> Any:
    return SimpleNamespace(tool_call={"name": tool_name, "args": args, "id": tc_id}, state={})


def _ok(content: str = "ok") -> Any:
    async def _h(request: Any) -> ToolMessage:
        return ToolMessage(
            content=content,
            name=str(request.tool_call["name"]),
            tool_call_id=str(request.tool_call["id"]),
            status="success",
        )

    return _h


@pytest.mark.asyncio
async def test_strict_read_before_edit_stale_and_touch_semantics(tmp_path: Path) -> None:
    ws = tmp_path / "repo"
    ws.mkdir()
    target = ws / "app.py"
    target.write_text("v1 = True\n", encoding="utf-8")

    tracker = FileReadTracker()
    leases = WorkspaceLeaseRegistry()
    mw = WorkspaceWriteGuardMiddleware()
    cat = rc.RunCatalog(
        session_id="sess-1",
        workspace_path=ws,
        mode="auto",
        artifacts_dir=tmp_path / "art",
        shell_guard=ShellGuard(),
        read_tracker=tracker,
        lease_registry=leases,
    )

    async with rc.RunContext.activate(cat):
        # 1. Editing unread existing file must be rejected
        unread = await mw.awrap_tool_call(_req("edit_file", {"file_path": "/app.py"}), _ok())
        assert isinstance(unread, ToolMessage) and unread.status == "error"
        assert "not been read yet" in str(unread.content)

        # 2. Deleting unread existing file must also be rejected
        unread_del = await mw.awrap_tool_call(_req("delete", {"file_path": "/app.py"}), _ok())
        assert isinstance(unread_del, ToolMessage) and unread_del.status == "error"

        # 3. Writing a brand-new file is allowed and records read state for follow-up edits
        new_wr = await mw.awrap_tool_call(_req("write_file", {"file_path": "/new.py"}), _ok())
        assert isinstance(new_wr, ToolMessage) and new_wr.status == "success"
        (ws / "new.py").write_text("created = 1\n", encoding="utf-8")
        tracker.record(ws / "new.py")
        seq_edit = await mw.awrap_tool_call(_req("edit_file", {"file_path": "/new.py"}), _ok())
        assert isinstance(seq_edit, ToolMessage) and seq_edit.status == "success"

        # 4. Reading app.py then touching mtime WITHOUT content change stays allowed
        read_res = await mw.awrap_tool_call(_req("read_file", {"file_path": "/app.py"}), _ok("v1"))
        assert isinstance(read_res, ToolMessage) and read_res.status == "success"
        st = target.stat()
        os.utime(target, ns=(st.st_atime_ns + 5_000_000, st.st_mtime_ns + 5_000_000))
        touch_edit = await mw.awrap_tool_call(_req("edit_file", {"file_path": "/app.py"}), _ok())
        assert isinstance(touch_edit, ToolMessage) and touch_edit.status == "success"

        # 5. External content change after read -> stale-write rejection until re-read
        target.write_text("external_edit = True\n", encoding="utf-8")
        stale = await mw.awrap_tool_call(_req("edit_file", {"file_path": "/app.py"}), _ok())
        assert isinstance(stale, ToolMessage) and stale.status == "error"
        assert "modified since read" in str(stale.content)

        # Re-read clears stale error
        await mw.awrap_tool_call(_req("read_file", {"file_path": "/app.py"}), _ok("external"))
        ok_edit = await mw.awrap_tool_call(_req("edit_file", {"file_path": "/app.py"}), _ok())
        assert isinstance(ok_edit, ToolMessage) and ok_edit.status == "success"

        # 6. Delete forgets read state so subsequent recreation conflicts if recreated externally
        del_res = await mw.awrap_tool_call(_req("delete", {"file_path": "/app.py"}), _ok())
        assert isinstance(del_res, ToolMessage) and del_res.status == "success"
        target.write_text("recreated_externally = True\n", encoding="utf-8")
        after_del = await mw.awrap_tool_call(_req("write_file", {"file_path": "/app.py"}), _ok())
        assert isinstance(after_del, ToolMessage) and after_del.status == "error"

        # 7. Non-workspace virtual mounts bypass lease & read-before-edit
        art = await mw.awrap_tool_call(
            _req("write_file", {"file_path": "/artifacts/implementation_plan.md"}), _ok()
        )
        assert isinstance(art, ToolMessage) and art.status == "success"


@pytest.mark.asyncio
async def test_ask_mode_read_persists_to_auto_mode_edit_and_shell_lease_rules(
    tmp_path: Path,
) -> None:
    ws = tmp_path / "repo"
    ws.mkdir()
    (ws / "mod.py").write_text("X = 1\n", encoding="utf-8")

    shared_tracker = FileReadTracker()
    leases = WorkspaceLeaseRegistry()
    mw = WorkspaceWriteGuardMiddleware()

    ask_cat = rc.RunCatalog(
        session_id="sess-shared",
        workspace_path=ws,
        mode="ask",
        artifacts_dir=tmp_path / "art",
        shell_guard=ShellGuard(),
        read_tracker=shared_tracker,
        lease_registry=None,
    )
    async with rc.RunContext.activate(ask_cat):
        res = await mw.awrap_tool_call(_req("read_file", {"file_path": "/mod.py"}), _ok("X = 1"))
        assert res.status == "success"

    # Simulate another session holding the workspace lease
    assert leases.try_acquire(ws, "other-sess") is None

    auto_cat = rc.RunCatalog(
        session_id="sess-shared",
        workspace_path=ws,
        mode="auto",
        artifacts_dir=tmp_path / "art",
        shell_guard=ShellGuard(),
        read_tracker=shared_tracker,
        lease_registry=leases,
        lease_wait_s=0.04,
    )
    async with rc.RunContext.activate(auto_cat):
        # Read-only execute bypasses the lease cleanly
        ro_exec = await mw.awrap_tool_call(_req("execute", {"command": "git status"}), _ok("clean"))
        assert ro_exec.status == "success"

        # Mutating execute hits lease conflict -> error + notice
        mut_exec = await mw.awrap_tool_call(_req("execute", {"command": "touch a.txt"}), _ok())
        assert mut_exec.status == "error"
        assert "other-sess" in str(mut_exec.content)
        assert auto_cat.notices and auto_cat.notices[-1]["kind"] == "workspace_busy"
        assert auto_cat.notices[-1]["blocking_session_id"] == "other-sess"

        # Once released, edit succeeds immediately because Ask mode read persisted
        await leases.release_session("other-sess")
        edit_res = await mw.awrap_tool_call(_req("edit_file", {"file_path": "/mod.py"}), _ok())
        assert edit_res.status == "success"


@pytest.mark.asyncio
async def test_write_guard_reraises_control_flow_exceptions(tmp_path: Path) -> None:
    ws = tmp_path / "repo"
    ws.mkdir()
    cat = rc.RunCatalog(
        session_id="sess-ctl",
        workspace_path=ws,
        mode="auto",
        artifacts_dir=tmp_path / "art",
        shell_guard=ShellGuard(),
        read_tracker=FileReadTracker(),
        lease_registry=WorkspaceLeaseRegistry(),
    )
    mw = WorkspaceWriteGuardMiddleware()

    async def _raise_bubble(_req_obj: Any) -> ToolMessage:
        raise GraphBubbleUp()

    async with rc.RunContext.activate(cat):
        with pytest.raises(GraphBubbleUp):
            await mw.awrap_tool_call(_req("write_file", {"file_path": "/fresh.py"}), _raise_bubble)
        await asyncio.sleep(0)
