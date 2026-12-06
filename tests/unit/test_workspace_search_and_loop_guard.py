"""Unit tests for pruned workspace search, repo map caching, LoopGuard, and explorer thinking."""

from __future__ import annotations

import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langgraph.prebuilt.tool_node import ToolCallRequest

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.middleware.loop_guard import LoopGuardMiddleware, LoopTracker
from backend.app.domains.agent.model_adapter import ModelFactory, ReasoningChatOpenAI
from backend.app.domains.agent.sandbox.repo_map import build_compact_repo_map
from backend.app.domains.agent.sandbox.sandbox_mounts import (
    GuardedLocalShellSandbox,
    VirtualWorkspaceRouter,
)
from backend.app.domains.agent.sandbox.shell_guard import ShellGuard
from backend.app.domains.agent.sandbox.workspace_search import (
    PrunedFilesystemBackend,
    PrunedLocalShellSandbox,
)
from backend.app.domains.agent.subagents import build_subagents
from backend.app.shared.llm_credentials import LLMCredentials


def test_pruned_glob_and_grep_skip_ignored_dirs_and_remain_fast(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ws = tmp_path / "repo"
    (ws / "src" / "app").mkdir(parents=True)
    (ws / "src" / "app" / "WorkspaceShell.tsx").write_text(
        "export function WorkspaceShell() { return null; }\n", encoding="utf-8"
    )
    (ws / "src" / "app" / "App.tsx").write_text(
        "import { WorkspaceShell } from './WorkspaceShell';\n", encoding="utf-8"
    )
    for idx in range(600):
        pkg_dir = ws / "node_modules" / f"pkg-{idx}"
        pkg_dir.mkdir(parents=True, exist_ok=True)
        (pkg_dir / f"index_{idx}.tsx").write_text(
            "export const WorkspaceShell = 1;\n", encoding="utf-8"
        )
    venv_dir = ws / ".venv" / "lib" / "python3.12"
    venv_dir.mkdir(parents=True)
    (venv_dir / "mod.py").write_text("WorkspaceShell = True\n", encoding="utf-8")

    # Force Python fallback path too so behavior without ripgrep is verified
    monkeypatch.setattr(PrunedFilesystemBackend, "_ripgrep_search", lambda *a, **kw: (None, False))

    for cls in (PrunedFilesystemBackend, PrunedLocalShellSandbox):
        backend = cls(root_dir=ws, virtual_mode=True)
        t0 = time.perf_counter()
        g_res = backend.glob("**/*.tsx")
        elapsed_glob = (time.perf_counter() - t0) * 1000
        assert g_res.error is None
        paths = [m["path"] for m in (g_res.matches or [])]
        assert paths == ["/src/app/App.tsx", "/src/app/WorkspaceShell.tsx"]
        assert elapsed_glob < 300

        t1 = time.perf_counter()
        gr_res = backend.grep("WorkspaceShell")
        elapsed_grep = (time.perf_counter() - t1) * 1000
        assert gr_res.error is None
        hit_paths = sorted({m["path"] for m in (gr_res.matches or [])})
        assert hit_paths == ["/src/app/App.tsx", "/src/app/WorkspaceShell.tsx"]
        assert elapsed_grep < 300

        # Explicit path inside an ignored directory is still searchable when explicitly requested
        explicit = backend.glob("**/*.tsx", path="/node_modules/pkg-0")
        assert [m["path"] for m in (explicit.matches or [])] == ["/node_modules/pkg-0/index_0.tsx"]


def test_build_compact_repo_map_excludes_noise_and_hits_cache(tmp_path: Path) -> None:
    ws = tmp_path / "proj"
    (ws / "backend" / "app").mkdir(parents=True)
    (ws / "node_modules" / "react").mkdir(parents=True)
    (ws / ".git" / "objects").mkdir(parents=True)
    (ws / "AGENTS.md").write_text("# rules\n", encoding="utf-8")
    (ws / "README.md").write_text("# readme\n", encoding="utf-8")

    first = build_compact_repo_map(ws)
    second = build_compact_repo_map(ws)
    assert first is second
    assert first.startswith("<workspace_layout>")
    assert "backend/ (app/)" in first
    assert "AGENTS.md" in first
    assert "node_modules" not in first
    assert ".git" not in first


@pytest.mark.asyncio
async def test_sandbox_mounts_use_pruned_workspace_backends(tmp_path: Path) -> None:
    ws = tmp_path / "ws"
    (ws / "src").mkdir(parents=True)
    (ws / "src" / "main.py").write_text("target_symbol = 1\n", encoding="utf-8")
    (ws / "node_modules" / "noise").mkdir(parents=True)
    (ws / "node_modules" / "noise" / "bad.py").write_text("target_symbol = 2\n", encoding="utf-8")

    cat = rc.RunCatalog(
        session_id="s-mount", workspace_path=ws, mode="ask",
        artifacts_dir=tmp_path / "art", shell_guard=ShellGuard(),
    )
    skills_dir = tmp_path / "skills"
    skills_dir.mkdir()
    ask_router = VirtualWorkspaceRouter(skills_dir, read_only_workspace=True)
    shell_router = GuardedLocalShellSandbox(skills_dir)

    async with rc.RunContext.activate(cat):
        assert [m["path"] for m in (ask_router.glob("**/*.py").matches or [])] == ["/src/main.py"]
        assert [m["path"] for m in (shell_router.glob("**/*.py").matches or [])] == ["/src/main.py"]


@pytest.mark.asyncio
async def test_loop_guard_warns_breaks_and_resets_on_mutation(tmp_path: Path) -> None:
    ws = tmp_path / "ws"
    ws.mkdir()
    tracker = LoopTracker(repeat_warn_at=3, repeat_stop_at=5, empty_warn_at=6)
    cat = rc.RunCatalog(
        session_id="s-loop", workspace_path=ws, mode="auto",
        artifacts_dir=tmp_path / "art", shell_guard=ShellGuard(),
        loop_tracker=tracker,
    )
    mw = LoopGuardMiddleware(scope="root")

    def _req(name: str, args: dict[str, object], cid: str) -> ToolCallRequest:
        return ToolCallRequest(
            tool_call={"id": cid, "name": name, "args": args},
            tool=None, state={}, runtime=None,  # type: ignore[arg-type]
        )

    async def _ok_handler(request: ToolCallRequest) -> ToolMessage:
        tc = request.tool_call
        return ToolMessage(content="same content", name=str(tc["name"]), tool_call_id=str(tc["id"]))

    async with rc.RunContext.activate(cat):
        r1 = await mw.awrap_tool_call(_req("read_file", {"file_path": "/a.py"}, "1"), _ok_handler)
        r2 = await mw.awrap_tool_call(_req("read_file", {"file_path": "/a.py"}, "2"), _ok_handler)
        r3 = await mw.awrap_tool_call(_req("read_file", {"file_path": "/a.py"}, "3"), _ok_handler)
        assert isinstance(r1, ToolMessage) and "[Loop Guard]" not in str(r1.content)
        assert isinstance(r2, ToolMessage) and "[Loop Guard]" not in str(r2.content)
        assert isinstance(r3, ToolMessage) and "3회 반복" in str(r3.content)
        assert tracker.force_wrap_up is False

        await mw.awrap_tool_call(_req("read_file", {"file_path": "/a.py"}, "4"), _ok_handler)
        r5 = await mw.awrap_tool_call(_req("read_file", {"file_path": "/a.py"}, "5"), _ok_handler)
        assert isinstance(r5, ToolMessage) and "반복 한도" in str(r5.content)
        assert tracker.force_wrap_up is True

        seen_overrides: list[object] = []

        async def _model_handler(req: object) -> str:
            seen_overrides.append(req)
            return "wrapped"

        fake_req = SimpleNamespace(
            system_message=None,
            messages=[],
            tools=[{"name": "read_file"}],
            override=lambda **kw: SimpleNamespace(**kw),
        )
        await mw.awrap_model_call(fake_req, _model_handler)  # type: ignore[arg-type]
        assert seen_overrides[0].tools == []  # type: ignore[attr-defined]

        # Mutating workspace resets repeat counters
        await mw.awrap_tool_call(_req("edit_file", {"file_path": "/a.py"}, "6"), _ok_handler)
        assert tracker.call_counts == {}


@pytest.mark.asyncio
async def test_subagent_loop_guard_stateless_and_explorer_disables_thinking() -> None:
    creds = LLMCredentials(
        base_url="http://localhost:8001/v1",
        model="qwen3.8-flash",
        api_key="sk-test",
        enable_thinking=True,
    )
    factory = ModelFactory()
    main_model = factory.build(creds)
    exp_model = factory.build(creds, disable_thinking=True)
    assert isinstance(main_model, ReasoningChatOpenAI)
    assert isinstance(exp_model, ReasoningChatOpenAI)
    assert main_model.extra_body == {"enable_thinking": True}
    assert exp_model.extra_body == {"enable_thinking": False}

    subs = build_subagents(
        mode="auto", model=main_model, explorer_model=exp_model,
        explorer_max_calls=20, reviewer_max_calls=25,
    )
    by_name = {s["name"]: s for s in subs}
    assert by_name["explorer"]["model"] is exp_model
    assert by_name["reviewer"]["model"] is main_model

    sub_mw = LoopGuardMiddleware(scope="subagent")
    repeated = [
        AIMessage(
            content="",
            tool_calls=[{"id": f"c{i}", "name": "grep", "args": {"pattern": "x"}}],
        )
        for i in range(5)
    ]
    fake_req = SimpleNamespace(
        system_message=None,
        messages=[HumanMessage("find x"), *repeated],
        tools=[{"name": "grep"}],
        override=lambda **kw: SimpleNamespace(**kw),
    )
    captured: list[object] = []

    async def _handler(req: object) -> str:
        captured.append(req)
        return "done"

    await sub_mw.awrap_model_call(fake_req, _handler)  # type: ignore[arg-type]
    assert captured[0].tools == []  # type: ignore[attr-defined]
