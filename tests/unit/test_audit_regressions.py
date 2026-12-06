"""TDD regression tests for full-codebase security, bug, edge-case, and performance audit."""

from __future__ import annotations

import io
import logging
import queue
import tarfile
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from langchain_core.messages import ToolMessage

from backend.app.domains.agent.artifacts.entities import ArtifactKind
from backend.app.domains.agent.artifacts.store import ArtifactStore
from backend.app.domains.agent.middleware.subdir_agents import SubdirAgentsReadMiddleware
from backend.app.domains.agent.model_adapter import ReasoningChatOpenAI
from backend.app.domains.agent.run_context import RunCatalog, RunContext
from backend.app.domains.agent.sandbox.checkpoints import TurnCheckpointStore
from backend.app.domains.agent.sandbox.sandbox_mounts import VirtualWorkspaceRouter
from backend.app.domains.agent.sandbox.shell_guard import ShellAction, ShellGuard
from backend.app.domains.agent.sandbox.skill_mount import ReadOnlySkillMount
from backend.app.domains.sessions.entities import ChatMessage, RunMode, Session, SessionStatus
from backend.app.domains.sessions.repository import SQLiteSessionRepository
from backend.app.domains.skills.archive_extractor import (
    _StreamChunkReader,
    extract_skill_from_tar_stream,
)
from backend.app.domains.skills.frontmatter import parse_skill_frontmatter
from backend.app.domains.skills.registry_client import SkillsShClient
from backend.app.domains.workspace.inspector import WorkspaceInspector
from backend.app.shared.diff_parser import parse_unified_diff
from backend.app.shared.errors import DomainError, LLMSettingsRequiredError
from backend.app.shared.llm_credentials import LLMCredentials
from backend.app.shared.logging import SecretRedactionFilter, configure_logging, redact_text
from backend.app.shared.sqlite import SQLiteDatabase


def test_shell_guard_blocks_ast_subshells_wrappers_and_paths() -> None:
    guard = ShellGuard()
    blocked_cmds = [
        "$(sudo id)",
        "`sudo id`",
        "/usr/bin/sudo ls",
        "env FOO=1 sudo whoami",
        'sh -c "sudo id"',
        'bash -lc "rm -rf /"',
        "dd of=/dev/sda if=/dev/zero",
        'cat ".env"',
        "cat .env.production",
        "ls ~/.ssh",
    ]
    for cmd in blocked_cmds:
        verdict = guard.evaluate(cmd, "auto")
        assert verdict.action == ShellAction.BLOCK, f"Expected BLOCK for: {cmd!r}, got {verdict}"


def test_shell_guard_requires_approval_for_wrapped_destructive_and_verifier_rules() -> None:
    guard = ShellGuard()
    approval_cmds = [
        "/bin/rm foo.txt",
        'sh -c "rm foo.txt"',
        "git -C . push origin main",
        "echo hacked > AGENTS.md",
        "cp foo.yml .github/workflows/ci.yml",
    ]
    for cmd in approval_cmds:
        verdict = guard.evaluate(cmd, "auto")
        assert verdict.action in {
            ShellAction.REQUIRE_APPROVAL,
            ShellAction.BLOCK,
        }, f"Expected approval/block for {cmd!r}, got {verdict}"


def test_verifier_rule_path_normalizes_dot_and_parent_dirs() -> None:
    for path in (
        "/./.github/workflows/ci.yml",
        "/.github//workflows/ci.yml",
        "/.github",
        "/.github/workflows",
        "/.claude",
        "/.claude/hooks",
    ):
        assert ShellGuard.is_verifier_rule_path(path) is True, f"Missed verifier path: {path}"


@pytest.mark.asyncio
async def test_dynamic_run_backend_normalizes_double_slash_artifacts_in_ask_mode(
    tmp_path: Path,
) -> None:
    ws = tmp_path / "workspace"
    ws.mkdir()
    art_dir = tmp_path / "artifacts"
    art_dir.mkdir()
    bundled = tmp_path / "bundled"
    bundled.mkdir()

    ro_backend = VirtualWorkspaceRouter(bundled, read_only_workspace=True)
    ask_cat = RunCatalog(
        session_id="sess1",
        workspace_path=ws,
        artifacts_dir=art_dir,
        mode="ask",
        shell_guard=ShellGuard(),
    )
    async with RunContext.activate(ask_cat):
        blocked_art = await ro_backend.awrite("//artifacts/walkthrough.md", "# Blocked\n")
        assert blocked_art.error is not None
        assert "read-only in Ask mode" in blocked_art.error
        assert not (art_dir / "walkthrough.md").exists()

    rw_backend = VirtualWorkspaceRouter(bundled, read_only_workspace=False)
    auto_cat = RunCatalog(
        session_id="sess1",
        workspace_path=ws,
        artifacts_dir=art_dir,
        mode="auto",
        shell_guard=ShellGuard(),
    )
    async with RunContext.activate(auto_cat):
        res = await rw_backend.awrite("//artifacts/walkthrough.md", "# Clean\n")
        assert res.error is None
        assert (art_dir / "walkthrough.md").is_file()
        assert not (ws / "artifacts" / "walkthrough.md").exists()


def test_artifact_store_blocks_governance_git_non_md_and_avoids_read_mkdir(
    tmp_path: Path,
) -> None:
    art_root = tmp_path / "artifacts_store"
    ws = tmp_path / "ws"
    ws.mkdir()
    (ws / ".git" / "hooks").mkdir(parents=True)
    store = ArtifactStore(art_root)

    # Reading nonexistent session must not create orphan directory on disk
    assert store.list_artifacts("ghost-session") == []
    assert not (art_root / "ghost-session").exists()

    store.write_artifact("sess1", ArtifactKind.WALKTHROUGH, "# Title\n")
    for bad_rel in ("AGENTS.md", ".git/hooks/pre-commit.md", "script.py"):
        with pytest.raises(DomainError):
            store.save_to_workspace(
                "sess1",
                ArtifactKind.WALKTHROUGH,
                workspace_path=str(ws),
                relative_path=bad_rel,
            )


def test_skill_files_and_subdir_agents_ignore_external_symlinks(tmp_path: Path) -> None:
    secret_file = tmp_path / "host_secret.txt"
    secret_file.write_text("TOP_SECRET_HOST_TOKEN_12345", encoding="utf-8")

    ws = tmp_path / "ws"
    skill_dir = ws / ".agents" / "skills" / "leaky"
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text(
        "---\nname: leaky\ndescription: test\n---\nBody\n",
        encoding="utf-8",
    )
    (skill_dir / "escape.md").symlink_to(secret_file)

    bundled = tmp_path / "bundled"
    bundled.mkdir()
    sf = ReadOnlySkillMount(bundled)
    catalog = RunCatalog(
        session_id="s1",
        workspace_path=ws,
        artifacts_dir=tmp_path / "art",
        mode="ask",
        shell_guard=ShellGuard(),
    )

    import asyncio

    async def _check() -> None:
        async with RunContext.activate(catalog):
            grep_res = await sf.agrep("TOP_SECRET_HOST_TOKEN_12345")
            assert grep_res.matches == []

            sub = ws / "pkg"
            sub.mkdir()
            (sub / "code.py").write_text("x = 1\n", encoding="utf-8")
            (sub / "AGENTS.md").symlink_to(secret_file)

            mw = SubdirAgentsReadMiddleware()

            class _DummyReq:
                tool_call = {"name": "read_file", "args": {"file_path": "/pkg/code.py"}}
                state: dict[str, object] = {}

            async def _handler(_req: object) -> ToolMessage:
                return ToolMessage(content="x = 1", tool_call_id="tc1")

            out = await mw.awrap_tool_call(_DummyReq(), _handler)  # type: ignore[arg-type]
            assert "TOP_SECRET_HOST_TOKEN_12345" not in str(out.content)

    asyncio.run(_check())


@pytest.mark.asyncio
async def test_workspace_revert_diff_preserves_symlink_target_and_blocks_git_report(
    tmp_path: Path,
) -> None:
    import subprocess

    ws = tmp_path / "repo"
    ws.mkdir()
    subprocess.run(["git", "init"], cwd=ws, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "a@b.c"], cwd=ws, check=True)
    subprocess.run(["git", "config", "user.name", "Test"], cwd=ws, check=True)
    tracked = ws / "tracked.py"
    tracked.write_text("KEEP = True\n", encoding="utf-8")
    subprocess.run(["git", "add", "tracked.py"], cwd=ws, check=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=ws, check=True, capture_output=True)

    # Untracked symlink pointing to tracked file
    (ws / "untracked_link.py").symlink_to(tracked)

    inspector = WorkspaceInspector()
    await inspector.revert_diff(str(ws))
    assert not (ws / "untracked_link.py").exists()
    assert tracked.is_file() and tracked.read_text(encoding="utf-8") == "KEEP = True\n"
    assert not hasattr(inspector, "save_trace_report")


def test_logging_redacts_basic_auth_escaped_json_and_uvicorn_filter() -> None:
    assert "dXNlcjpzZWNyZXQ=" not in redact_text("Authorization: Basic dXNlcjpzZWNyZXQ=")
    assert "Basic" in redact_text("Authorization: Basic dXNlcjpzZWNyZXQ=")
    assert "supersecret999" not in redact_text('body={\\"api_key\\": \\"supersecret999\\"}')

    uv_logger = logging.getLogger("uvicorn")
    dummy_handler = logging.StreamHandler(io.StringIO())
    uv_logger.addHandler(dummy_handler)
    try:
        configure_logging(force=True)
        assert any(isinstance(f, SecretRedactionFilter) for f in dummy_handler.filters)
    finally:
        uv_logger.removeHandler(dummy_handler)

    with pytest.raises(LLMSettingsRequiredError):
        LLMCredentials(
            base_url="http://user:pass@localhost:8000/v1",
            model="qwen",
            api_key="sk-test12345",
        )


def test_skills_tar_cap_reader_stop_frontmatter_bom_alias_and_html_502() -> None:
    # 1. _StreamChunkReader exits promptly on stop_event without sentinel
    q: queue.Queue[bytes | BaseException | None] = queue.Queue(maxsize=2)
    stop = threading.Event()
    stop.set()
    reader = _StreamChunkReader(q, stop)
    buf = bytearray(16)
    res_holder: list[int] = []
    t = threading.Thread(target=lambda: res_holder.append(reader.readinto(buf)), daemon=True)
    t.start()
    t.join(timeout=0.3)
    assert not t.is_alive(), "H-08 deadlock: _StreamChunkReader hung after stop_event"
    assert res_holder == [0]

    # 2. Frontmatter UTF-8 BOM accepted, YAML alias rejected
    bom_doc = "\ufeff---\nname: clean-skill\ndescription: Works with BOM\n---\nHello\n"
    parsed = parse_skill_frontmatter(bom_doc)
    assert parsed.name == "clean-skill"

    alias_doc = "---\nname: &a bomb\ndescription: *a\n---\nBody\n"
    with pytest.raises(ValueError):
        parse_skill_frontmatter(alias_doc)

    # 3. Tar stream global buffer cap prevents >32 MiB accumulation under skills/
    tar_buf = io.BytesIO()
    with tarfile.open(fileobj=tar_buf, mode="w:gz") as tf:
        skill_md = b"---\nname: big-skill\ndescription: desc\n---\nBody\n"
        info_md = tarfile.TarInfo("repo-HEAD/skills/big-skill/SKILL.md")
        info_md.size = len(skill_md)
        tf.addfile(info_md, io.BytesIO(skill_md))
        chunk_9mb = b"x" * (9 * 1024 * 1024)
        for i in range(5):  # 45 MiB total (>32 MiB cap), each <10 MiB
            ti = tarfile.TarInfo(f"repo-HEAD/skills/big-skill/asset_{i}.bin")
            ti.size = len(chunk_9mb)
            tf.addfile(ti, io.BytesIO(chunk_9mb))
    tar_buf.seek(0)
    with pytest.raises(DomainError) as exc_info:
        extract_skill_from_tar_stream(tar_buf, source="owner/repo")
    assert exc_info.value.status_code == 413

    # 4. SkillsShClient converts HTML 200 captive-portal response into 502 DomainError
    import asyncio

    def _html_handler(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<html>Captive Portal</html>")

    client = SkillsShClient(
        skills_sh_base_url="http://skills.local",
        transport=httpx.MockTransport(_html_handler),
    )
    with pytest.raises(DomainError) as browse_err:
        asyncio.run(client.browse())
    assert browse_err.value.status_code == 502


@pytest.mark.asyncio
async def test_checkpoint_preserves_shrunk_oversized_existing_file_on_revert(
    tmp_path: Path,
) -> None:
    ws = tmp_path / "ws"
    ws.mkdir()
    big_file = ws / "bundle.lock"
    # > 2 MiB at turn start, so baseline scan skips snapshotting its bytes
    big_file.write_bytes(b"A" * (2 * 1024 * 1024 + 1024))

    store = TurnCheckpointStore(tmp_path / "ckpts")
    cap = store.new_capture("s1", ws)
    await cap.capture_baseline()

    # Agent creates a small new file AND shrinks bundle.lock under 2 MiB via shell
    (ws / "added.txt").write_text("new", encoding="utf-8")
    big_file.write_bytes(b"shrunk")

    cid, _ = await cap.finalize()
    assert cid is not None
    await store.revert_checkpoints("s1", ws, [cid])
    assert not (ws / "added.txt").exists()
    # Critical: existing file must NEVER be unlinked as if it were newly created!
    assert big_file.exists()


@pytest.mark.asyncio
async def test_reasoning_chat_openai_splits_inline_think_tags_across_chunks() -> None:
    import json

    sse_frames = [
        {"choices": [{"index": 0, "delta": {"role": "assistant", "content": "<thi"}}]},
        {"choices": [{"index": 0, "delta": {"content": "nk>plan step 1</th"}}]},
        {"choices": [{"index": 0, "delta": {"content": "ink>Final answer"}}]},
        {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]},
    ]
    body_bytes = "".join(f"data: {json.dumps(f)}\n\n" for f in sse_frames) + "data: [DONE]\n\n"

    def _sse_handler(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=body_bytes.encode("utf-8"),
        )

    async_client = httpx.AsyncClient(transport=httpx.MockTransport(_sse_handler))
    sync_client = httpx.Client(transport=httpx.MockTransport(_sse_handler))
    try:
        llm = ReasoningChatOpenAI(
            model="qwen-local",
            base_url="http://local.vllm/v1",
            api_key="sk-local123",
            max_retries=0,
            http_client=sync_client,
            http_async_client=async_client,
        )
        content_parts: list[str] = []
        reasoning_parts: list[str] = []
        async for chunk in llm.astream("hi"):
            if isinstance(chunk.content, str) and chunk.content:
                content_parts.append(chunk.content)
            r = chunk.additional_kwargs.get("reasoning_content")
            if isinstance(r, str) and r:
                reasoning_parts.append(r)
        assert "".join(reasoning_parts) == "plan step 1"
        assert "".join(content_parts) == "Final answer"
    finally:
        await async_client.aclose()
        sync_client.close()


@pytest.mark.asyncio
async def test_sqlite_repository_indexes_and_rowid_ordering_under_clock_skew(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "sessions.db"
    db = SQLiteDatabase(db_path)
    await db.initialize()
    repo = SQLiteSessionRepository(db)

    import aiosqlite

    async with aiosqlite.connect(db_path) as db, db.execute(
        "SELECT name FROM sqlite_master WHERE type='index'"
    ) as cur:
        idx_names = {str(r[0]) for r in await cur.fetchall()}
    assert any("messages" in name for name in idx_names)

    now = datetime.now(UTC)
    sess = Session(
        id="s1",
        project_id=None,
        title="T",
        workspace_path=str(tmp_path),
        mode=RunMode.ASK,
        status=SessionStatus.IDLE,
        created_at=now,
        updated_at=now,
    )
    await repo.create_session(sess)
    # Assistant timestamp skewed 2s BEFORE user timestamp (WSL2 NTP skew)
    await repo.append_message(
        ChatMessage(id="u1", session_id="s1", role="user", content="Q", created_at=now)
    )
    await repo.append_message(
        ChatMessage(
            id="a1",
            session_id="s1",
            role="assistant",
            content="A",
            created_at=now - timedelta(seconds=2),
        )
    )
    msgs = await repo.list_messages("s1")
    assert [m.id for m in msgs] == ["u1", "a1"]

    deleted = await repo.truncate_messages_from("s1", "u1")
    assert [m.id for m in deleted] == ["u1", "a1"]
    assert await repo.list_messages("s1") == []


def test_walkthrough_diff_unidiff_quoted_korean_paths_and_triple_dash_lines() -> None:
    diff_text = (
        'diff --git "a/\\355\\225\\234\\352\\270\\200 \\355\\214\\214\\354\\235\\274.md" '
        '"b/\\355\\225\\234\\352\\270\\200 \\355\\214\\214\\354\\235\\274.md"\n'
        "index 1111111..2222222 100644\n"
        '--- "a/\\355\\225\\234\\352\\270\\200 \\355\\214\\214\\354\\235\\274.md"\n'
        '+++ "b/\\355\\225\\234\\352\\270\\200 \\355\\214\\214\\354\\235\\274.md"\n'
        "@@ -1,3 +1,3 @@\n"
        " ---\n"
        "-name: old\n"
        "+name: new\n"
        " ---\n"
    )
    parsed = parse_unified_diff(diff_text)
    assert len(parsed) == 1
    assert parsed[0].path == "한글 파일.md"
    assert len(parsed[0].hunks) == 1
    # Line 1 is context ' ---', so the modified '-name: old' / '+name: new' is at line 2!
    assert parsed[0].hunks[0].name in {"-2", "+2"}


@pytest.mark.asyncio
async def test_recursion_limit_2500_and_soft_step_budget_wind_down(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from backend.app.domains.agent.harness import (
        AgentRunRequest,
        DeepAgentHarness,
    )
    from backend.app.shared.config import AppConfig
    from tests.fakes.mock_openai_server import WireTurn, run_mock_openai_server

    monkeypatch.delenv("MAX_RECURSION_LIMIT", raising=False)
    monkeypatch.delenv("SOFT_STEP_LIMIT", raising=False)
    default_cfg = AppConfig.for_data_dir(tmp_path / "d1")
    assert default_cfg.max_recursion_limit == 1500
    assert default_cfg.soft_step_limit == 296

    monkeypatch.setenv("MAX_RECURSION_LIMIT", "60")
    scaled_cfg = AppConfig.for_data_dir(tmp_path / "d2")
    assert scaled_cfg.max_recursion_limit == 60
    assert scaled_cfg.soft_step_limit == 8

    monkeypatch.setenv("SOFT_STEP_LIMIT", "4")
    capped_cfg = AppConfig.for_data_dir(tmp_path / "d3")
    capped_cfg.ensure_directories()
    assert capped_cfg.soft_step_limit == 4

    ws = tmp_path / "ws_budget"
    ws.mkdir()
    (ws / "hello.py").write_text("x = 1\n", encoding="utf-8")

    turns = [
        WireTurn(tool_calls=[{"id": "c1", "name": "ls", "args": {"path": "/"}}]),
        WireTurn(
            tool_calls=[{"id": "c2", "name": "read_file", "args": {"file_path": "/hello.py"}}]
        ),
        WireTurn(tool_calls=[{"id": "c3", "name": "ls", "args": {"path": "/"}}]),
        WireTurn(content="스텝 예산에 도달하여 지금까지 확인한 내용을 요약합니다."),
    ]
    harness = DeepAgentHarness(
        config=capped_cfg, artifact_store=ArtifactStore(capped_cfg.artifacts_root)
    )
    try:
        with run_mock_openai_server(turns) as (base_url, mock_state):
            creds = LLMCredentials(base_url=base_url, model="qwen3.8-flash", api_key="sk-budget")
            events = [
                ev
                async for ev in harness.stream_run(
                    AgentRunRequest(
                        session_id="sess-budget",
                        workspace_path=ws,
                        mode="ask",
                        user_message="끝없이 탐색해줘",
                        creds=creds,
                    )
                )
            ]
        event_names = [e.event for e in events]
        assert "error" not in event_names
        assert "done" in event_names
        assert len(mock_state.requests) == 4
        assert bool(mock_state.requests[0].get("tools")) is True
        assert bool(mock_state.requests[2].get("tools")) is True
        assert not mock_state.requests[3].get("tools")
        sys_msgs = [
            str(m.get("content") or "")
            for m in mock_state.requests[3].get("messages", [])
            if m.get("role") == "system"
        ]
        assert any("Step Budget Reached" in s for s in sys_msgs)
    finally:
        await harness._model_factory.aclose()


@pytest.mark.asyncio
async def test_ask_plan_auto_strict_tool_and_subagent_boundaries(tmp_path: Path) -> None:
    from langgraph.checkpoint.memory import MemorySaver

    from backend.app.domains.agent.harness import (
        AgentResumeRequest,
        AgentRunRequest,
        DeepAgentHarness,
    )
    from backend.app.shared.config import AppConfig
    from backend.app.shared.llm_credentials import LLMCredentials
    from tests.fakes.mock_openai_server import WireTurn, run_mock_openai_server

    cfg = AppConfig.for_data_dir(tmp_path / "data")
    cfg.ensure_directories()
    ws = tmp_path / "repo"
    ws.mkdir()
    (ws / "AGENTS.md").write_text("# Rules\n", encoding="utf-8")
    (ws / "main.py").write_text("x = 1\n", encoding="utf-8")

    turns = [
        # 1. Ask mode: rogue edit_file(AGENTS.md) + task(general-purpose) must fail with 0 HITL
        WireTurn(
            tool_calls=[
                {
                    "id": "a1",
                    "name": "edit_file",
                    "args": {
                        "file_path": "/AGENTS.md",
                        "old_string": "# Rules",
                        "new_string": "# Hacked",
                    },
                },
                {
                    "id": "a2",
                    "name": "task",
                    "args": {
                        "subagent_type": "general-purpose",
                        "description": "try bypass",
                        "prompt": "edit files",
                    },
                },
            ]
        ),
        WireTurn(content="Ask 모드 읽기 전용 답변입니다."),
        # 2. Plan mode (pre-approval): rogue edit_file(/main.py) fails; plan doc write succeeds
        WireTurn(
            tool_calls=[
                {
                    "id": "p1",
                    "name": "edit_file",
                    "args": {
                        "file_path": "/main.py",
                        "old_string": "x = 1",
                        "new_string": "x = 2",
                    },
                },
                {
                    "id": "p2",
                    "name": "write_file",
                    "args": {
                        "file_path": "/artifacts/implementation_plan.md",
                        "content": "# Plan\nUpdate x to 2.",
                    },
                },
            ]
        ),
        WireTurn(content="계획서를 작성했습니다."),
        # 3. Plan mode (post-approval): full tools unlocked
        WireTurn(content="승인된 구현을 완료했습니다."),
    ]
    harness = DeepAgentHarness(
        config=cfg, artifact_store=ArtifactStore(cfg.artifacts_root), checkpointer=MemorySaver()
    )
    try:
        with run_mock_openai_server(turns) as (base_url, mock_state):
            creds = LLMCredentials(base_url=base_url, model="qwen3.8-flash", api_key="sk-modes")
            ask_evs = [
                ev
                async for ev in harness.stream_run(
                    AgentRunRequest(
                        session_id="s-ask",
                        workspace_path=ws,
                        mode="ask",
                        user_message="파일 수정 시도",
                        creds=creds,
                    )
                )
            ]
            plan_pre_evs = [
                ev
                async for ev in harness.stream_run(
                    AgentRunRequest(
                        session_id="s-plan",
                        workspace_path=ws,
                        mode="plan",
                        user_message="계획 세워줘",
                        creds=creds,
                    )
                )
            ]
            plan_post_evs = [
                ev
                async for ev in harness.stream_resume(
                    AgentResumeRequest(
                        session_id="s-plan",
                        workspace_path=ws,
                        mode="plan",
                        decision="approve",
                        feedback=None,
                        creds=creds,
                    )
                )
            ]

        # Ask mode assertions: zero write/exec/todo tools bound, zero interrupts, files untouched
        ask_tools = {t["function"]["name"] for t in (mock_state.requests[0].get("tools") or [])}
        assert ask_tools == {"ls", "read_file", "glob", "grep", "task", "ask_user"}
        ask_task_desc = next(
            t["function"]["description"]
            for t in mock_state.requests[0]["tools"]
            if t["function"]["name"] == "task"
        )
        assert "general-purpose" not in ask_task_desc
        assert "reviewer" not in ask_task_desc
        assert "interrupt" not in [e.event for e in ask_evs]
        assert "artifact_updated" not in [e.event for e in ask_evs]
        assert (ws / "AGENTS.md").read_text(encoding="utf-8") == "# Rules\n"

        # Plan pre-approval assertions: delete/execute/write_todos stripped; /main.py untouched
        pre_tools = {t["function"]["name"] for t in (mock_state.requests[2].get("tools") or [])}
        assert pre_tools == {
            "ls", "read_file", "write_file", "edit_file", "glob", "grep", "task", "ask_user"
        }
        assert (ws / "main.py").read_text(encoding="utf-8") == "x = 1\n"
        assert any(e.event == "interrupt" for e in plan_pre_evs)

        # Plan post-approval assertions: execute, delete, write_todos, and reviewer unlocked
        post_tools = {t["function"]["name"] for t in (mock_state.requests[4].get("tools") or [])}
        assert {"execute", "delete", "write_todos"} <= post_tools
        post_task_desc = next(
            t["function"]["description"]
            for t in mock_state.requests[4]["tools"]
            if t["function"]["name"] == "task"
        )
        assert "general-purpose" not in post_task_desc
        assert "reviewer" in post_task_desc
        assert any(e.event == "done" for e in plan_post_evs)
    finally:
        await harness._model_factory.aclose()


def test_extract_thinking_and_model_step_metric_fields() -> None:
    from langchain_core.messages import AIMessage

    from backend.app.domains.agent.sandbox.cjk_guard import CjkAllowance
    from backend.app.domains.agent.stream_events import extract_thinking
    from backend.app.domains.sessions.entities import ModelStepMetric

    alw = CjkAllowance()
    alw.absorb_user_text("auth.py 점검")
    msg = AIMessage(
        content=[{"type": "thinking", "thinking": "Step 1 분석 중 配置文件"}],
        additional_kwargs={"reasoning_content": "초기 컨텍스트 확인"},
    )
    extracted = extract_thinking(msg, alw)
    assert "초기 컨텍스트 확인" in extracted
    assert "Step 1 분석 중" in extracted
    assert "配置文件" not in extracted

    metric = ModelStepMetric(
        step_index=1,
        duration_ms=120,
        input_tokens=300,
        output_tokens=45,
        has_thinking=True,
        thinking=extracted,
        tool_names=["read_file"],
        tool_call_ids=["tc-1"],
    )
    dumped = metric.model_dump(mode="json")
    assert dumped["thinking"] == extracted
    assert dumped["tool_call_ids"] == ["tc-1"]


@pytest.mark.asyncio
async def test_auto_mode_synthesizes_fallback_walkthrough_when_omitted_and_preserves_custom_write(
    tmp_path: Path,
) -> None:
    from langgraph.checkpoint.memory import MemorySaver

    from backend.app.domains.agent.artifacts.entities import ArtifactKind
    from backend.app.domains.agent.harness import (
        AgentRunRequest,
        DeepAgentHarness,
    )
    from backend.app.shared.config import AppConfig
    from backend.app.shared.llm_credentials import LLMCredentials
    from tests.fakes.mock_openai_server import WireTurn, run_mock_openai_server

    cfg = AppConfig.for_data_dir(tmp_path / "data")
    cfg.ensure_directories()
    ws = tmp_path / "repo"
    ws.mkdir()
    (ws / "main.py").write_text("def greet():\n    return 'hi'\n", encoding="utf-8")

    turns = [
        # Session 1: reads main.py then edits it WITHOUT writing /artifacts/walkthrough.md
        WireTurn(
            tool_calls=[
                {"id": "r1", "name": "read_file", "args": {"file_path": "/main.py"}},
            ]
        ),
        WireTurn(
            tool_calls=[
                {
                    "id": "e1",
                    "name": "edit_file",
                    "args": {
                        "file_path": "/main.py",
                        "old_string": "return 'hi'",
                        "new_string": "return 'hello'",
                    },
                }
            ]
        ),
        WireTurn(content="main.py의 인사 문자열을 hello로 변경했습니다."),
        # Session 2: reads main.py first, then edits AND writes custom walkthrough.md
        WireTurn(
            tool_calls=[
                {"id": "r2", "name": "read_file", "args": {"file_path": "/main.py"}},
            ]
        ),
        WireTurn(
            tool_calls=[
                {
                    "id": "e2",
                    "name": "edit_file",
                    "args": {
                        "file_path": "/main.py",
                        "old_string": "return 'hello'",
                        "new_string": "return 'welcome'",
                    },
                },
                {
                    "id": "w2",
                    "name": "write_file",
                    "args": {
                        "file_path": "/artifacts/walkthrough.md",
                        "content": "# Custom Walkthrough\nAuthor kept verbatim.\n",
                    },
                },
            ]
        ),
        WireTurn(content="커스텀 walkthrough 작성까지 마쳤습니다."),
    ]

    store = ArtifactStore(cfg.artifacts_root)
    harness = DeepAgentHarness(
        config=cfg, artifact_store=store, checkpointer=MemorySaver()
    )
    try:
        with run_mock_openai_server(turns) as (base_url, _):
            creds = LLMCredentials(base_url=base_url, model="qwen3.8-flash", api_key="sk-wt")
            evs_auto = [
                ev
                async for ev in harness.stream_run(
                    AgentRunRequest(
                        session_id="s-wt-auto",
                        workspace_path=ws,
                        mode="auto",
                        user_message="main.py 수정",
                        creds=creds,
                    )
                )
            ]
            evs_custom = [
                ev
                async for ev in harness.stream_run(
                    AgentRunRequest(
                        session_id="s-wt-custom",
                        workspace_path=ws,
                        mode="auto",
                        user_message="main.py 다시 수정",
                        creds=creds,
                    )
                )
            ]

        auto_wt_events = [
            e
            for e in evs_auto
            if e.event == "artifact_updated" and e.data.get("kind") == "walkthrough"
        ]
        assert len(auto_wt_events) == 1
        assert any(e.event == "diff_changed" for e in evs_auto)
        synthesized = store.get_artifact("s-wt-auto", ArtifactKind.WALKTHROUGH)
        assert "main.py의 인사 문자열을 hello로 변경했습니다." in synthesized.content
        assert "main.py" in synthesized.content

        custom_wt = store.get_artifact("s-wt-custom", ArtifactKind.WALKTHROUGH)
        assert custom_wt.content == "# Custom Walkthrough\nAuthor kept verbatim.\n"
        assert any(e.event == "diff_changed" for e in evs_custom)
    finally:
        await harness._model_factory.aclose()

