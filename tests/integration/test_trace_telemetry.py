"""Integration tests for step/token telemetry (`model_step` + `trace`) and L&L report export."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app.main import create_app
from backend.app.shared.config import AppConfig
from tests.fakes.mock_openai_server import WireTurn, run_mock_openai_server


def _parse_sse(raw_text: str) -> list[tuple[str, dict[str, object]]]:
    events: list[tuple[str, dict[str, object]]] = []
    current_event = "message"
    data_lines: list[str] = []
    for line in raw_text.splitlines():
        if line.startswith("event:"):
            current_event = line.removeprefix("event:").strip()
        elif line.startswith("data:"):
            data_lines.append(line.removeprefix("data:").strip())
        elif line == "" and data_lines:
            events.append((current_event, json.loads("\n".join(data_lines))))
            current_event = "message"
            data_lines = []
    if data_lines:
        events.append((current_event, json.loads("\n".join(data_lines))))
    return events


def _init_git_workspace(repo: Path) -> None:
    repo.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init"], cwd=repo, check=True, capture_output=True)
    subprocess.run(
        ["git", "config", "user.email", "trace@example.com"],
        cwd=repo,
        check=True,
        capture_output=True,
    )
    subprocess.run(
        ["git", "config", "user.name", "Trace Tester"],
        cwd=repo,
        check=True,
        capture_output=True,
    )
    (repo / "service.py").write_text("def status() -> str:\n    return 'idle'\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)


def test_wire_sse_emits_model_steps_persists_turn_trace_and_exports_ll_markdown(
    tmp_path: Path,
) -> None:
    workspace = tmp_path / "repo"
    _init_git_workspace(workspace)

    turns = [
        WireTurn(
            reasoning="Inspecting service.py first.",
            tool_calls=[{"name": "read_file", "args": {"file_path": "/service.py"}}],
            input_tokens=310,
            output_tokens=65,
        ),
        WireTurn(
            reasoning="Updating status() to ready.",
            tool_calls=[
                {
                    "name": "edit_file",
                    "args": {
                        "file_path": "/service.py",
                        "old_string": "return 'idle'",
                        "new_string": "return 'ready'",
                    },
                }
            ],
            input_tokens=420,
            output_tokens=80,
        ),
        WireTurn(
            reasoning="Summarizing changes.",
            content="`service.py` 상태를 `ready`로 변경했습니다.",
            input_tokens=510,
            output_tokens=45,
        ),
    ]

    with run_mock_openai_server(turns=turns) as (base_url, _mock_state):
        headers = {
            "X-LLM-Base-Url": base_url,
            "X-LLM-Model": "qwen3.8-flash",
            "X-LLM-Api-Key": "sk-trace-secret-token-999",
            "X-LLM-Enable-Thinking": "true",
        }
        cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=workspace)
        app = create_app(config=cfg)

        with TestClient(app) as client:
            sid = client.post(
                "/api/sessions",
                json={"workspace_path": str(workspace), "mode": "auto"},
            ).json()["id"]

            resp = client.post(
                f"/api/sessions/{sid}/messages/stream",
                json={"content": "status를 ready로 바꿔줘", "mode": "auto"},
                headers=headers,
            )
            assert resp.status_code == 200
            events = _parse_sse(resp.text)

            # 1. Live SSE emitted 3 model_step events with token counts & tool names
            step_events = [d for n, d in events if n == "model_step"]
            assert len(step_events) == 3
            assert step_events[0]["step_index"] == 1
            assert step_events[0]["input_tokens"] == 310
            assert step_events[0]["output_tokens"] == 65
            assert step_events[0]["tool_names"] == ["read_file"]
            assert step_events[1]["tool_names"] == ["edit_file"]
            assert step_events[2]["tool_names"] == []

            # 2. Persisted SQLite ChatMessage.trace survives reload with summed tokens & steps
            detail = client.get(f"/api/sessions/{sid}").json()
            assistant_msgs = [m for m in detail["messages"] if m["role"] == "assistant"]
            assert len(assistant_msgs) == 1
            trace = assistant_msgs[0].get("trace")
            assert isinstance(trace, dict)
            assert trace["input_tokens"] == 310 + 420 + 510
            assert trace["output_tokens"] == 65 + 80 + 45
            assert len(trace["steps"]) == 3

            # 3. Export L&L Markdown report safely inside workspace (scrubs secrets & blocks escape)
            export_ok = client.post(
                "/api/workspace/trace-report",
                json={
                    "workspace_path": str(workspace),
                    "rel_path": "docs/AGENT_TRACE_LL.md",
                    "content": (
                        "# Agent Trace L&L\nToken sample: Bearer sk-trace-secret-token-999\n"
                    ),
                },
            )
            assert export_ok.status_code == 200
            saved_file = workspace / "docs" / "AGENT_TRACE_LL.md"
            assert saved_file.is_file()
            saved_text = saved_file.read_text(encoding="utf-8")
            assert "sk-trace-secret-token-999" not in saved_text
            assert "[REDACTED]" in saved_text

            # Reject path traversal and governance check file overwrite
            escape_resp = client.post(
                "/api/workspace/trace-report",
                json={
                    "workspace_path": str(workspace),
                    "rel_path": "../escape.md",
                    "content": "# Escape",
                },
            )
            assert escape_resp.status_code == 403

            gov_resp = client.post(
                "/api/workspace/trace-report",
                json={
                    "workspace_path": str(workspace),
                    "rel_path": "AGENTS.md",
                    "content": "# Overwrite rules",
                },
            )
            assert gov_resp.status_code == 403


def test_workspace_prompt_preview_returns_mode_memory_and_subagent_prompts(
    tmp_path: Path,
) -> None:
    workspace = tmp_path / "repo-prompt"
    _init_git_workspace(workspace)
    (workspace / "AGENTS.md").write_text(
        "# Repo Guidelines\nUse strict typing.\n",
        encoding="utf-8",
    )

    cfg = AppConfig.for_data_dir(tmp_path / ".data-prompt", default_workspace_path=workspace)
    app = create_app(config=cfg)
    with TestClient(app) as client:
        auto_resp = client.get(
            "/api/workspace/prompt-preview",
            params={"path": str(workspace), "mode": "auto"},
        )
        assert auto_resp.status_code == 200
        auto_data = auto_resp.json()
        assert auto_data["mode"] == "auto"
        assert "Auto mode" in auto_data["assembled_system_prompt"]
        assert str(workspace) in auto_data["assembled_system_prompt"]
        assert "Repo Guidelines" in auto_data["repo_agents_md"]
        assert "<agent_memory>" in auto_data["memory_template"]
        assert sorted(auto_data["subagent_prompts"].keys()) == ["explorer", "reviewer"]

        ask_resp = client.get(
            "/api/workspace/prompt-preview",
            params={"path": str(workspace), "mode": "ask"},
        )
        assert ask_resp.status_code == 200
        ask_data = ask_resp.json()
        assert ask_data["mode"] == "ask"
        assert "Ask mode" in ask_data["assembled_system_prompt"]
        assert list(ask_data["subagent_prompts"].keys()) == ["explorer"]
