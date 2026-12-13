"""Regression tests for backend memory leaks, subprocess cleanup, and bottlenecks."""

from __future__ import annotations

import asyncio
import base64
import os
import signal
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import HumanMessage, ToolMessage

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.artifacts.store import ArtifactStore
from backend.app.domains.agent.compaction import estimate_message_content_tokens
from backend.app.domains.agent.middleware.language_guard import _sync_allowance
from backend.app.domains.agent.model_adapter import ModelFactory
from backend.app.domains.agent.sandbox.cjk_guard import CjkAllowance, CjkStreamSanitizer
from backend.app.domains.agent.sandbox.sandbox_mounts import GuardedLocalShellSandbox
from backend.app.domains.agent.sandbox.shell_guard import ShellAction, ShellGuard
from backend.app.domains.agent.stream_events import truncate_tool_args
from backend.app.main import create_app
from backend.app.shared.config import AppConfig
from backend.app.shared.git_cli import run_git_checked
from backend.app.shared.llm_credentials import LLMCredentials
from tests.fakes.fake_chat_model import ScriptedReasoningChatModel, ScriptedTurn


class _FakeModelFactory(ModelFactory):
    def __init__(self, model: ScriptedReasoningChatModel) -> None:
        super().__init__()
        self._model = model

    def build(self, creds: LLMCredentials, *, disable_thinking: bool = False):  # type: ignore[override]
        return self._model


def _headers() -> dict[str, str]:
    return {
        "X-LLM-Base-Url": "http://localhost:8001/v1",
        "X-LLM-Model": "test-model",
        "X-LLM-Api-Key": "sk-test-key",
        "X-LLM-Enable-Thinking": "true",
    }


@pytest.mark.asyncio
async def test_shell_cancel_kills_process_group(tmp_path: Path) -> None:
    skills_dir = tmp_path / "skills"
    artifacts_dir = tmp_path / "artifacts"
    ws = tmp_path / "ws"
    for d in (skills_dir, artifacts_dir, ws):
        d.mkdir()
    pid_file = ws / "child.pid"
    sandbox = GuardedLocalShellSandbox(bundled_skills_dir=skills_dir)
    cat = rc.RunCatalog(
        session_id="cancel-test",
        workspace_path=ws,
        mode="auto",
        artifacts_dir=artifacts_dir,
        shell_guard=ShellGuard(),
    )
    async with rc.RunContext.activate(cat):
        cmd = f"echo $$ > {pid_file} && sleep 30"
        task = asyncio.create_task(sandbox.aexecute(cmd, timeout=30))
        for _ in range(50):
            if pid_file.exists() and pid_file.read_text(encoding="utf-8").strip():
                break
            await asyncio.sleep(0.02)
        assert pid_file.exists(), "Shell process never started"
        child_pid = int(pid_file.read_text(encoding="utf-8").strip())
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        await asyncio.sleep(0.1)
        alive = True
        try:
            os.kill(child_pid, 0)
        except OSError:
            alive = False
        if alive:
            try:
                os.killpg(os.getpgid(child_pid), signal.SIGKILL)
            except OSError:
                os.kill(child_pid, signal.SIGKILL)
        assert not alive, f"Cancelled shell leaked surviving process PID={child_pid}"


def test_checkpoint_lazy_baseline_and_sqlite_pruning(tmp_path: Path) -> None:
    ws = tmp_path / "repo"
    ws.mkdir()
    for i in range(15):
        (ws / f"src_{i}.py").write_text(f"VAL = {i}\n" * 50, encoding="utf-8")

    model = ScriptedReasoningChatModel(
        turns=[
            ScriptedTurn(content="Read-only explanation without mutating workspace."),
            ScriptedTurn(
                tool_calls=[
                    {"name": "read_file", "args": {"file_path": "/src_0.py"}},
                ]
            ),
            ScriptedTurn(content="Reviewed image and src_0.py."),
        ]
    )
    cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=ws)
    app = create_app(config=cfg, model_factory=_FakeModelFactory(model))

    with TestClient(app) as client:
        sess = client.post("/api/sessions", json={"workspace_path": str(ws), "mode": "auto"}).json()
        sid = sess["id"]

        # Turn 1: pure Q&A in auto mode MUST write 0 checkpoint blobs
        r1 = client.post(
            f"/api/sessions/{sid}/messages/stream",
            headers=_headers(),
            json={"content": "Explain what src_0.py does", "mode": "auto"},
        )
        assert r1.status_code == 200
        blobs_dir = cfg.checkpoints_root / sid / "blobs"
        blob_count = len(list(blobs_dir.glob("*"))) if blobs_dir.exists() else 0
        assert blob_count == 0, f"Read-only turn eagerly wrote {blob_count} checkpoint blobs"

        # Upload a small PNG and run Turn 2 with a tool step
        png_bytes = (
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
            b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\x0f\x00"
            b"\x00\x01\x01\x00\x05\x18\xd8N\x00\x00\x00\x00IEND\xaeB`\x82"
        )
        up = client.post(
            f"/api/sessions/{sid}/attachments",
            files={"file": ("pixel.png", png_bytes, "image/png")},
        )
        assert up.status_code == 201
        att_id = up.json()["id"]

        r2 = client.post(
            f"/api/sessions/{sid}/messages/stream",
            headers=_headers(),
            json={"content": "Check this screenshot", "mode": "auto", "attachment_ids": [att_id]},
        )
        assert r2.status_code == 200

        # Verify SQLite checkpoints pruned to 1 root row and raw base64 stripped
        import sqlite3

        with sqlite3.connect(cfg.sqlite_path) as conn:
            ckpt_rows = conn.execute(
                "SELECT checkpoint FROM checkpoints WHERE thread_id = ?", (sid,)
            ).fetchall()
            assert len(ckpt_rows) == 1, f"Expected 1 pruned checkpoint row, got {len(ckpt_rows)}"
            raw_blob = ckpt_rows[0][0] or b""
            b64_needle = base64.b64encode(png_bytes)
            assert b64_needle not in raw_blob, "Persisted checkpoint retained raw base64 image"

        # Create orphaned artifact/attachment folders and verify prune_orphaned_storage cleans them
        orphan_att = cfg.attachments_root / "orphan_sess_1"
        orphan_art = cfg.artifacts_root / "orphan_sess_1"
        orphan_att.mkdir(parents=True)
        orphan_art.mkdir(parents=True)
        (orphan_att / "junk.txt").write_text("x", encoding="utf-8")
        (orphan_art / "task.md").write_text("x", encoding="utf-8")

        removed = asyncio.run(app.state.container.session_service.prune_orphaned_storage())
        assert removed >= 2
        assert not orphan_att.exists()
        assert not orphan_art.exists()


def test_language_guard_incremental_and_shell_guard_thread_safety() -> None:
    guard = ShellGuard()
    commands = [
        "ls -la",
        "git status --short",
        "pytest -q tests/unit",
        "rm -rf /",
        "echo hello > AGENTS.md",
        "cat .env",
    ]

    def _worker(idx: int) -> list[ShellAction]:
        out: list[ShellAction] = []
        for i in range(40):
            cmd = commands[(idx + i) % len(commands)]
            out.append(guard.evaluate(cmd, "auto").action)
            _ = guard.is_read_only_command(cmd)
        return out

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(_worker, range(8)))
    assert len(results) == 8
    assert all(len(r) == 40 for r in results)

    # Incremental allowance matches full scan and handles regex fast-path sanitization
    alw = CjkAllowance()
    msgs: list[HumanMessage | ToolMessage] = [
        HumanMessage(content="Review file with 漢 character", id="m1"),
        ToolMessage(
            content="workspace contains 字 token",
            name="read_file",
            tool_call_id="t1",
            id="m2",
        ),
    ]
    _sync_allowance(alw, msgs[:1])
    assert "漢" in alw.observed_chars
    assert "字" not in alw.observed_chars
    _sync_allowance(alw, msgs)
    assert {"漢", "字"} <= alw.observed_chars

    san = CjkStreamSanitizer(alw)
    assert san.sanitize("Pure English and 한국어 code.") == "Pure English and 한국어 code."
    assert san.sanitize("Keep 漢 and 字, drop 测，试。") == "Keep 漢 and 字, drop ."
    assert san.sanitize("Hello 世界 world") == "Hello world"


@pytest.mark.asyncio
async def test_bounded_tool_args_git_timeout_and_plan_version_cap(tmp_path: Path) -> None:
    # Oversized tool arg truncation
    big = "x" * 25_000
    truncated = truncate_tool_args({"file_path": "/a.py", "content": big, "nested": [big]})
    assert truncated["file_path"] == "/a.py"
    assert len(truncated["content"]) < 17_000
    assert "truncated" in truncated["content"]
    assert "truncated" in truncated["nested"][0]

    # Multimodal token estimation skips base64 data URLs
    huge_b64 = "data:image/png;base64," + ("A" * 2_000_000)
    est = estimate_message_content_tokens(
        [
            {"type": "text", "text": "Look at this UI"},
            {"type": "image_url", "image_url": {"url": huge_b64}},
        ]
    )
    assert est < 400, f"Base64 image inflated token estimate to {est}"

    # Git CLI timeout kills cleanly
    code, _, err = await run_git_checked(tmp_path, "--version", timeout_s=5.0)
    assert code == 0 and err == ""
    t_code, _, t_err = await run_git_checked(
        tmp_path,
        "-c",
        "alias.hang=!sleep 10",
        "hang",
        timeout_s=0.15,
    )
    assert t_code == 124
    assert "timed out" in t_err

    # ArtifactStore caps plan versions at 20
    store = ArtifactStore(tmp_path / "artifacts")
    for idx in range(25):
        store.archive_plan_snapshot("sess-ver", f"# Plan version {idx}\nbody")
    versions = store.list_plan_versions("sess-ver")
    assert len(versions) == 20
    assert versions[-1].version == 25
    assert versions[0].version == 6
