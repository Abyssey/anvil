"""Integration tests for POST /api/sessions/{id}/compact and compacted thread re-hydration."""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app.main import create_app
from backend.app.shared.config import AppConfig
from tests.fakes.mock_openai_server import WireTurn, run_mock_openai_server


def test_session_compact_endpoint_persists_summary_resets_thread_and_slices_prior_history(
    tmp_path: Path,
) -> None:
    ws = tmp_path / "repo"
    ws.mkdir()
    (ws / "auth.py").write_text(
        "def verify(t: str) -> bool:\n    return bool(t)\n", encoding="utf-8"
    )

    turns = [
        WireTurn(
            content="OLD_MARKER_TEXT: auth.py에서 빈 문자열을 차단하도록 확인했습니다.",
            input_tokens=4200,
            output_tokens=180,
        ),
        WireTurn(
            content=(
                "## 세션 목표 (Session Intent)\nauth.py 검증 규칙 정리\n\n"
                "## 핵심 결정 및 맥락 (Key Decisions & Context)\n토큰 규칙 우선 보존"
            ),
            input_tokens=900,
            output_tokens=90,
        ),
        WireTurn(
            content="압축 요약을 바탕으로 다음 작업을 진행합니다.",
            input_tokens=500,
            output_tokens=40,
        ),
    ]

    with run_mock_openai_server(turns) as (mock_url, mock_state):
        cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=ws)
        app = create_app(config=cfg)
        headers = {
            "X-LLM-Base-Url": mock_url,
            "X-LLM-Model": "qwen3.8-flash",
            "X-LLM-Api-Key": "sk-compact-test",
            "X-LLM-Enable-Thinking": "false",
            "X-LLM-Context-Window": "65536",
        }
        with TestClient(app) as client:
            sess = client.post(
                "/api/sessions",
                json={"workspace_path": str(ws), "mode": "ask", "title": "Compact Test"},
            ).json()
            sid = sess["id"]

            # Missing LLM credentials -> 428
            no_creds = client.post(f"/api/sessions/{sid}/compact", json={"focus": "토큰"})
            assert no_creds.status_code == 428

            # Empty session -> 400 NOTHING_TO_COMPACT
            empty_res = client.post(f"/api/sessions/{sid}/compact", headers=headers, json={})
            assert empty_res.status_code == 400
            assert empty_res.json()["error"]["code"] == "NOTHING_TO_COMPACT"

            # Run first normal conversation turn
            stream_res = client.post(
                f"/api/sessions/{sid}/messages/stream",
                headers=headers,
                json={"content": "INITIAL_USER_TURN: auth.py 설명해줘", "mode": "ask"},
            )
            assert stream_res.status_code == 200
            assert "OLD_MARKER_TEXT" in stream_res.text

            # Compact active conversation with focus
            comp_res = client.post(
                f"/api/sessions/{sid}/compact",
                headers=headers,
                json={"focus": "토큰 규칙"},
            )
            assert comp_res.status_code == 200
            payload = comp_res.json()
            assert payload["before_tokens"] >= 4380
            assert payload["after_tokens"] < payload["before_tokens"]
            assert payload["compacted_messages"] == 2
            assert payload["focus"] == "토큰 규칙"
            assert payload["summary_message"]["compaction"]["compacted_messages"] == 2
            assert "토큰 규칙" in str(mock_state.requests[1]["messages"][-1]["content"])

            # Persisted session detail preserves compaction metadata
            detail = client.get(f"/api/sessions/{sid}").json()
            comp_msgs = [m for m in detail["messages"] if m.get("compaction") is not None]
            assert len(comp_msgs) == 1
            assert comp_msgs[0]["compaction"]["after_tokens"] == payload["after_tokens"]

            # Subsequent turn should re-hydrate from the compacted summary only
            next_res = client.post(
                f"/api/sessions/{sid}/messages/stream",
                headers=headers,
                json={"content": "이어서 다음 테스트 알려줘", "mode": "ask"},
            )
            assert next_res.status_code == 200
            forwarded = json.dumps(mock_state.requests[-1]["messages"], ensure_ascii=False)
            assert "[이전 대화 압축 요약]" in forwarded
            assert "INITIAL_USER_TURN" not in forwarded
            assert "OLD_MARKER_TEXT" not in forwarded
