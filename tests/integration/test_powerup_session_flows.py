"""Integration tests for @ mentions, image attachments, /btw, /fork, and /review flows."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app.main import create_app
from backend.app.shared.config import AppConfig
from tests.fakes.mock_openai_server import WireTurn, run_mock_openai_server

_PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


def _parse_sse(raw: str) -> tuple[str, list[tuple[str, dict[str, object]]]]:
    tokens: list[str] = []
    events: list[tuple[str, dict[str, object]]] = []
    cur_ev = "message"
    for line in raw.splitlines():
        if line.startswith("event: "):
            cur_ev = line.removeprefix("event: ").strip()
        elif line.startswith("data: "):
            data = json.loads(line.removeprefix("data: "))
            events.append((cur_ev, data))
            if cur_ev == "token" and isinstance(data.get("text"), str):
                tokens.append(data["text"])
    return "".join(tokens), events


def _init_git_repo(repo: Path) -> None:
    repo.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init"], cwd=repo, check=True, capture_output=True)
    subprocess.run(
        ["git", "config", "user.email", "test@example.com"],
        cwd=repo,
        check=True,
        capture_output=True,
    )
    subprocess.run(
        ["git", "config", "user.name", "Test"], cwd=repo, check=True, capture_output=True
    )
    (repo / "src").mkdir(exist_ok=True)
    (repo / "src" / "app.py").write_text("VALUE = 'before'\n", encoding="utf-8")
    subprocess.run(["git", "add", "src/app.py"], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)


def test_multimodal_attachments_mentions_fork_btw_and_review_flows(tmp_path: Path) -> None:
    ws = tmp_path / "repo"
    _init_git_repo(ws)

    turns = [
        # Turn 1: image + mention message
        WireTurn(content="스크린샷과 src/app.py 내용을 함께 확인했습니다."),
        # Turn 2: /btw side question
        WireTurn(reasoning="사이드 질문 검토", content="현재 VALUE는 'before'입니다."),
        # Turn 3: concurrent /btw while active run marker is set
        WireTurn(content="실행 중에도 `/btw`는 동시 응답 가능합니다."),
        # Turn 4: follow-up in forked session verifying history re-hydration
        WireTurn(content="포크된 세션에서 이전 맥락을 이어받았습니다."),
        # Turn 5: Vision error 400 on second image send
        WireTurn(
            error_status=400,
            error_message="This model does not support image_url multimodal input.",
        ),
    ]

    with run_mock_openai_server(turns) as (mock_url, mock_state):
        cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=ws)
        app = create_app(config=cfg)
        headers = {
            "X-LLM-Base-Url": mock_url,
            "X-LLM-Model": "qwen3.8-flash",
            "X-LLM-Api-Key": "sk-powerup-test",
            "X-LLM-Enable-Thinking": "false",
        }
        with TestClient(app) as client:
            # 1. Mention paths discovery
            paths_res = client.get(
                "/api/workspace/paths",
                params={"path": str(ws), "q": "app", "limit": 10},
            )
            assert paths_res.status_code == 200
            assert paths_res.json()[0]["path"] == "src/app.py"

            # 2. Create session and upload screenshot attachment
            sess = client.post(
                "/api/sessions",
                json={"workspace_path": str(ws), "mode": "ask", "title": "Powerup Test"},
            ).json()
            sid = sess["id"]

            bad_up = client.post(
                f"/api/sessions/{sid}/attachments",
                files={"file": ("bad.png", b"plain text", "image/png")},
            )
            assert bad_up.status_code == 415

            up_res = client.post(
                f"/api/sessions/{sid}/attachments",
                files={"file": ("ui.png", _PNG_BYTES, "image/png")},
            )
            assert up_res.status_code == 201
            att = up_res.json()

            dl_res = client.get(att["url"])
            assert dl_res.status_code == 200
            assert dl_res.headers["x-content-type-options"] == "nosniff"
            assert dl_res.content == _PNG_BYTES

            # 3. Image-only + @mention stream message -> forwarded as multimodal content
            stream_res = client.post(
                f"/api/sessions/{sid}/messages/stream",
                headers=headers,
                json={
                    "content": "",
                    "mode": "ask",
                    "attachment_ids": [att["id"]],
                    "mentioned_paths": ["src/app.py"],
                },
            )
            assert stream_res.status_code == 200
            stream_text, _ = _parse_sse(stream_res.text)
            assert "스크린샷과 src/app.py" in stream_text

            first_req_msgs = mock_state.requests[0]["messages"]
            last_user = first_req_msgs[-1]
            assert isinstance(last_user["content"], list)
            text_blocks = [b["text"] for b in last_user["content"] if b.get("type") == "text"]
            img_blocks = [b for b in last_user["content"] if b.get("type") == "image_url"]
            assert any("VALUE = 'before'" in t for t in text_blocks)
            assert len(img_blocks) == 1
            assert img_blocks[0]["image_url"]["url"].startswith("data:image/png;base64,")

            detail = client.get(f"/api/sessions/{sid}").json()
            assert len(detail["messages"]) == 2
            assert detail["messages"][0]["attachments"][0]["id"] == att["id"]
            assert detail["messages"][0]["mentioned_paths"] == ["src/app.py"]

            # 4. /btw pre-SSE validation & zero-persistence side answer
            btw_missing = client.post(
                "/api/sessions/does-not-exist/btw/stream",
                headers=headers,
                json={"question": "이건?"},
            )
            assert btw_missing.status_code == 404

            btw_no_creds = client.post(
                f"/api/sessions/{sid}/btw/stream",
                json={"question": "VALUE가 뭔가요?"},
            )
            assert btw_no_creds.status_code == 428

            btw_res = client.post(
                f"/api/sessions/{sid}/btw/stream",
                headers=headers,
                json={"question": "VALUE가 뭔가요?", "mentioned_paths": ["src/app.py"]},
            )
            assert btw_res.status_code == 200
            btw_text, _ = _parse_sse(btw_res.text)
            assert "현재 VALUE는 'before'입니다." in btw_text
            # Verify /btw also succeeds even if main session is marked actively running
            svc = app.state.container.session_service
            svc._active_runs.add(sid)
            try:
                btw_busy = client.post(
                    f"/api/sessions/{sid}/btw/stream",
                    headers=headers,
                    json={"question": "실행 중에도 되나요?"},
                )
                assert btw_busy.status_code == 200
                assert "done" in btw_busy.text
            finally:
                svc._active_runs.discard(sid)
            # Verify /btw did NOT write any new messages into SQLite!
            assert len(client.get(f"/api/sessions/{sid}").json()["messages"]) == 2

            # 5. /fork clones messages + attachments independently into a fresh session
            first_user_id = detail["messages"][0]["id"]
            partial_fork = client.post(
                f"/api/sessions/{sid}/fork",
                json={"up_to_message_id": first_user_id, "title": "First Turn Only"},
            )
            assert partial_fork.status_code == 201
            assert len(partial_fork.json()["messages"]) == 1

            fork_res = client.post(
                f"/api/sessions/{sid}/fork",
                json={"title": "Forked Check"},
            )
            assert fork_res.status_code == 201
            fork_data = fork_res.json()
            fork_sid = fork_data["session"]["id"]
            assert fork_sid != sid
            assert fork_data["session"]["title"] == "Forked Check"
            assert len(fork_data["messages"]) == 2
            fork_att_url = fork_data["messages"][0]["attachments"][0]["url"]
            assert f"/api/sessions/{fork_sid}/attachments/" in fork_att_url
            assert client.get(fork_att_url).status_code == 200

            follow_res = client.post(
                f"/api/sessions/{fork_sid}/messages/stream",
                headers=headers,
                json={"content": "방금 이야기 이어가자", "mode": "ask"},
            )
            assert follow_res.status_code == 200
            follow_text, _ = _parse_sse(follow_res.text)
            assert "포크된 세션" in follow_text

            # 6. Vision-unsupported 400 emits clear Korean error message
            vis_err_res = client.post(
                f"/api/sessions/{sid}/messages/stream",
                headers=headers,
                json={"content": "이 이미지 봐줘", "attachment_ids": [att["id"]]},
            )
            assert vis_err_res.status_code == 200
            _, vis_events = _parse_sse(vis_err_res.text)
            err_msgs = [str(d.get("message") or "") for ev, d in vis_events if ev == "error"]
            assert any("Vision" in m and "지원하지 않습니다" in m for m in err_msgs)

            # 7. /review errors on clean workspace, succeeds when diff exists
            clean_rev = client.post(f"/api/sessions/{sid}/review", json={})
            assert clean_rev.status_code == 400
            assert clean_rev.json()["error"]["code"] == "NOTHING_TO_REVIEW"

            (ws / "src" / "app.py").write_text("VALUE = 'after'\n", encoding="utf-8")
            rev_res = client.post(f"/api/sessions/{sid}/review", json={"focus": "변경 값 확인"})
            assert rev_res.status_code == 201
            rev_data = rev_res.json()
            assert rev_data["session"]["mode"] == "ask"
            assert rev_data["source_session_id"] == sid
            assert rev_data["dirty_file_count"] == 1
            assert "+VALUE = 'after'" in rev_data["review_prompt"]
            assert "변경 값 확인" in rev_data["review_prompt"]

            # 8. Missing attachment fails fast BEFORE SSE opens
            missing_att_res = client.post(
                f"/api/sessions/{sid}/messages/stream",
                headers=headers,
                json={"content": "", "attachment_ids": ["nonexistent1"]},
            )
            assert missing_att_res.status_code == 404
            _ = json.loads(missing_att_res.text)


def test_default_approve_mode_unified_text_attachment_and_session_promotion(tmp_path: Path) -> None:
    ws = tmp_path / "repo-approve"
    _init_git_repo(ws)

    turns = [
        # Turn 1: Q&A with attached markdown file -> answers directly with no interrupt
        WireTurn(content="첨부된 스펙 문서를 확인했습니다."),
        # Turn 2 step 1: request file write -> pauses at file_approval interrupt
        WireTurn(
            tool_calls=[
                {
                    "name": "write_file",
                    "args": {"file_path": "/hello.py", "content": "print('hello')\n"},
                }
            ]
        ),
        # Turn 2 step 2: after approve_session resume, runs pytest without a second prompt
        WireTurn(
            tool_calls=[
                {"name": "execute", "args": {"command": "pytest --version"}},
            ]
        ),
        # Turn 2 final response
        WireTurn(content="hello.py 생성과 검증을 완료했습니다."),
    ]

    with run_mock_openai_server(turns) as (mock_url, mock_state):
        cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=ws)
        app = create_app(config=cfg)
        headers = {
            "X-LLM-Base-Url": mock_url,
            "X-LLM-Model": "qwen3.8-flash",
            "X-LLM-Api-Key": "sk-approve-test",
            "X-LLM-Enable-Thinking": "false",
        }
        with TestClient(app) as client:
            sess = client.post(
                "/api/sessions",
                json={"workspace_path": str(ws), "title": "Approve Default"},
            ).json()
            assert sess["mode"] == "approve"
            sid = sess["id"]

            # Upload local markdown text file through unified /attachments endpoint
            up = client.post(
                f"/api/sessions/{sid}/attachments",
                files={"file": ("spec.md", b"# Spec\nMust print hello.\n", "text/markdown")},
            )
            assert up.status_code == 201
            att = up.json()
            assert att["kind"] == "text"
            assert att["mime_type"] == "text/plain"
            assert client.get(att["url"]).status_code == 200

            # Q&A turn injects attached file text cleanly without permission prompt
            qa_res = client.post(
                f"/api/sessions/{sid}/messages/stream",
                headers=headers,
                json={"content": "이 스펙 설명해줘", "attachment_ids": [att["id"]]},
            )
            assert qa_res.status_code == 200
            qa_text, qa_evs = _parse_sse(qa_res.text)
            assert "첨부된 스펙 문서를 확인했습니다" in qa_text
            assert not any(ev == "interrupt" for ev, _ in qa_evs)
            first_user_payload = json.dumps(mock_state.requests[0]["messages"], ensure_ascii=False)
            assert "Must print hello." in first_user_payload

            # Edit turn triggers file_approval interrupt in default approve mode
            edit_res = client.post(
                f"/api/sessions/{sid}/messages/stream",
                headers=headers,
                json={"content": "hello.py 만들어줘"},
            )
            assert edit_res.status_code == 200
            _, edit_evs = _parse_sse(edit_res.text)
            interrupts = [d for ev, d in edit_evs if ev == "interrupt"]
            assert len(interrupts) == 1
            assert interrupts[0]["kind"] == "file_approval"

            # Promote to session-wide auto via decision="approve_session"
            promo_res = client.post(
                f"/api/sessions/{sid}/resume",
                headers=headers,
                json={"decision": "approve_session"},
            )
            assert promo_res.status_code == 200
            promo_text, promo_evs = _parse_sse(promo_res.text)
            assert not any(ev == "interrupt" for ev, _ in promo_evs)
            assert "hello.py 생성과 검증을 완료했습니다" in promo_text
            assert (ws / "hello.py").read_text(encoding="utf-8") == "print('hello')\n"

            updated_sess = client.get(f"/api/sessions/{sid}").json()["session"]
            assert updated_sess["mode"] == "auto"
            assert updated_sess["status"] == "idle"
