"""Integration TDD regression tests for C-01 (stream_resume Revert), C-03, and M-01."""

from __future__ import annotations

import subprocess
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app.main import create_app
from backend.app.shared.config import AppConfig
from tests.fakes.mock_openai_server import WireTurn, run_mock_openai_server


def _init_git_repo(repo: Path) -> None:
    repo.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "a@b.c"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.name", "Audit"], cwd=repo, check=True)


def test_security_headers_and_cross_origin_csrf_rejection(tmp_path: Path) -> None:
    ws = tmp_path / "repo"
    _init_git_repo(ws)
    cfg = AppConfig.for_data_dir(tmp_path / "data", default_workspace_path=ws)
    app = create_app(config=cfg)

    with TestClient(app) as client:
        res = client.get("/api/projects")
        assert res.status_code == 200
        assert res.headers.get("x-content-type-options") == "nosniff"
        assert res.headers.get("x-frame-options") == "DENY"

        csrf = client.post(
            "/api/projects",
            headers={"Origin": "http://evil.example.com"},
            json={"path": str(ws)},
        )
        assert csrf.status_code == 403


def test_stream_resume_captures_baseline_so_revert_preserves_existing_repo_files(
    tmp_path: Path,
) -> None:
    ws = tmp_path / "repo"
    _init_git_repo(ws)
    keep_file = ws / "existing_important.py"
    keep_file.write_text("IMPORTANT = 42\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=ws, check=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=ws, check=True, capture_output=True)

    turns = [
        # Turn 1 (Plan mode): writes implementation_plan.md then triggers plan_review interrupt
        WireTurn(
            tool_calls=[
                {
                    "id": "call_plan_1",
                    "name": "write_file",
                    "args": {
                        "file_path": "/artifacts/implementation_plan.md",
                        "content": "# Plan\n1. Create generated.py\n",
                    },
                }
            ]
        ),
        WireTurn(content="구현 계획서를 작성했습니다. 승인해 주세요."),
        # Turn 2 (after stream_resume approve): writes /generated.py in workspace
        WireTurn(
            tool_calls=[
                {
                    "id": "call_write_gen",
                    "name": "write_file",
                    "args": {
                        "file_path": "/generated.py",
                        "content": "GENERATED = True\n",
                    },
                }
            ]
        ),
        WireTurn(content="generated.py 생성을 완료했습니다."),
        # Turn 3 (follow-up after early SSE close check for C-03)
        WireTurn(content="연속 요청도 409 없이 정상 처리됩니다."),
    ]

    cfg = AppConfig.for_data_dir(tmp_path / "data", default_workspace_path=ws)
    app = create_app(config=cfg)

    with run_mock_openai_server(turns) as (base_url, _state), TestClient(app) as client:
        headers = {
            "X-LLM-Base-Url": base_url,
            "X-LLM-Model": "qwen3.8-flash",
            "X-LLM-Api-Key": "sk-testsecret123",
        }
        sess_resp = client.post(
            "/api/sessions",
            json={"workspace_path": str(ws), "mode": "plan"},
        )
        assert sess_resp.status_code in {200, 201}
        sid = sess_resp.json()["id"]

        plan_stream = client.post(
            f"/api/sessions/{sid}/messages/stream",
            headers=headers,
            json={"content": "Create generated.py", "mode": "plan"},
        )
        assert plan_stream.status_code == 200
        assert "event: interrupt" in plan_stream.text

        resume_stream = client.post(
            f"/api/sessions/{sid}/resume",
            headers=headers,
            json={"decision": "approve"},
        )
        assert resume_stream.status_code == 200
        assert (ws / "generated.py").is_file()
        assert keep_file.is_file()

        detail = client.get(f"/api/sessions/{sid}").json()
        first_msg_id = detail["messages"][0]["id"]
        rev = client.post(
            f"/api/sessions/{sid}/revert",
            json={"message_id": first_msg_id},
        )
        assert rev.status_code == 200
        assert not (ws / "generated.py").exists()
        assert keep_file.is_file(), "CRITICAL C-01: Revert deleted pre-existing repo file!"
        assert keep_file.read_text(encoding="utf-8") == "IMPORTANT = 42\n"

        # C-03 check: early SSE close must release session slot so next stream succeeds
        with client.stream(
            "POST",
            f"/api/sessions/{sid}/messages/stream",
            headers=headers,
            json={"content": "Quick check", "mode": "ask"},
        ) as s_resp:
            assert s_resp.status_code == 200
            for _line in s_resp.iter_lines():
                break

        followup = client.post(
            f"/api/sessions/{sid}/messages/stream",
            headers=headers,
            json={"content": "Second check", "mode": "ask"},
        )
        assert followup.status_code == 200
