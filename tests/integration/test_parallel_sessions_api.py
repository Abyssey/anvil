"""Integration tests for concurrent multi-session SSE streaming and WORKSPACE_BUSY guards."""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessageChunk
from langchain_core.outputs import ChatGenerationChunk, ChatResult

from backend.app.domains.agent.model_adapter import ModelFactory
from backend.app.main import create_app
from backend.app.shared.config import AppConfig
from backend.app.shared.llm_credentials import LLMCredentials


class _BarrierChatModel(BaseChatModel):
    """Async mock chat model proving two SSE streams progress and overlap concurrently."""

    started_calls: list[str]
    hold_seconds: float = 0.40
    in_flight: int = 0
    max_in_flight: int = 0

    @property
    def _llm_type(self) -> str:
        return "barrier-mock"

    def bind_tools(self, tools: Any, **kwargs: Any) -> _BarrierChatModel:
        return self

    def _generate(self, messages: Any, stop: Any = None, **kwargs: Any) -> ChatResult:
        raise NotImplementedError

    async def _astream(
        self, messages: Any, stop: Any = None, run_manager: Any = None, **kwargs: Any
    ) -> AsyncIterator[ChatGenerationChunk]:
        prompt_text = "\n".join(str(getattr(m, "content", "")) for m in messages)
        tag = (
            "ALPHA" if "PROMPT_A" in prompt_text
            else ("BETA" if "PROMPT_B" in prompt_text else "OTHER")
        )
        self.in_flight += 1
        self.max_in_flight = max(self.max_in_flight, self.in_flight)
        try:
            self.started_calls.append(tag)
            yield ChatGenerationChunk(message=AIMessageChunk(content=f"start-{tag} "))
            await asyncio.sleep(self.hold_seconds)
            yield ChatGenerationChunk(
                message=AIMessageChunk(
                    content=f"done-{tag}",
                    usage_metadata={"input_tokens": 120, "output_tokens": 16, "total_tokens": 136},
                )
            )
        finally:
            self.in_flight -= 1


def _headers() -> dict[str, str]:
    return {
        "X-LLM-Base-Url": "http://localhost:8001/v1",
        "X-LLM-Model": "mock-parallel",
        "X-LLM-Api-Key": "sk-parallel-key",
        "X-LLM-Enable-Thinking": "false",
    }


def _parse_sse(raw_text: str) -> list[tuple[str, dict[str, Any]]]:
    out: list[tuple[str, dict[str, Any]]] = []
    ev_name = "message"
    for line in raw_text.splitlines():
        if line.startswith("event:"):
            ev_name = line[6:].strip()
        elif line.startswith("data:"):
            out.append((ev_name, json.loads(line[5:].strip())))
    return out


@pytest.mark.asyncio
@pytest.mark.parametrize("journal_mode", ["WAL", "DELETE"])
async def test_two_sessions_stream_concurrently_without_stalling_even_in_delete_mode(
    tmp_path: Path, journal_mode: str
) -> None:
    ws = tmp_path / "repo"
    ws.mkdir()
    (ws / "app.py").write_text("print('ok')\n", encoding="utf-8")

    started_calls: list[str] = []
    model = _BarrierChatModel(started_calls=started_calls, hold_seconds=0.45)

    class _Factory(ModelFactory):
        def build(self, creds: LLMCredentials, *, disable_thinking: bool = False) -> BaseChatModel:
            return model

    cfg = AppConfig.for_data_dir(
        tmp_path / f"data-{journal_mode}",
        default_workspace_path=ws,
        sqlite_journal_mode=journal_mode,
    )
    app = create_app(config=cfg, model_factory=_Factory())

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            sa_res = await client.post(
                "/api/sessions", json={"workspace_path": str(ws), "mode": "ask"}
            )
            sb_res = await client.post(
                "/api/sessions", json={"workspace_path": str(ws), "mode": "ask"}
            )
            sa, sb = sa_res.json(), sb_res.json()

            async def _run_sse(sid: str, content: str) -> httpx.Response:
                return await client.post(
                    f"/api/sessions/{sid}/messages/stream",
                    headers=_headers(),
                    json={"content": content, "mode": "ask", "pinned_skills": []},
                )

            t0 = time.perf_counter()
            res_a, res_b = await asyncio.gather(
                _run_sse(sa["id"], "PROMPT_A 확인해줘"),
                _run_sse(sb["id"], "PROMPT_B 확인해줘"),
            )
            elapsed = time.perf_counter() - t0

            assert res_a.status_code == 200
            assert res_b.status_code == 200
            evs_a = _parse_sse(res_a.text)
            evs_b = _parse_sse(res_b.text)
            assert any(e == "done" for e, _ in evs_a)
            assert any(e == "done" for e, _ in evs_b)
            tokens_a = "".join(str(d.get("text", "")) for e, d in evs_a if e == "token")
            tokens_b = "".join(str(d.get("text", "")) for e, d in evs_b if e == "token")
            assert "start-ALPHA done-ALPHA" in tokens_a
            assert "start-BETA done-BETA" in tokens_b
            assert set(model.started_calls) == {"ALPHA", "BETA"}
            # Concurrent overlap check: both models overlapped in flight & finished < 2*hold_seconds
            assert model.max_in_flight == 2
            assert elapsed < 0.85

            det_a = (await client.get(f"/api/sessions/{sa['id']}")).json()
            det_b = (await client.get(f"/api/sessions/{sb['id']}")).json()
            assert det_a["session"]["status"] == "idle"
            assert det_b["session"]["status"] == "idle"
            assert any("done-ALPHA" in m["content"] for m in det_a["messages"])
            assert any("done-BETA" in m["content"] for m in det_b["messages"])


@pytest.mark.asyncio
async def test_same_workspace_auto_starts_concurrently_and_lazy_lease_protects_writes_and_revert(
    tmp_path: Path,
) -> None:
    ws1 = tmp_path / "repo1"
    ws1.mkdir()
    (ws1 / "app.py").write_text("X = 1\n", encoding="utf-8")

    started_calls: list[str] = []
    model = _BarrierChatModel(started_calls=started_calls, hold_seconds=0.45)

    class _Factory(ModelFactory):
        def build(self, creds: LLMCredentials, *, disable_thinking: bool = False) -> BaseChatModel:
            return model

    cfg = AppConfig.for_data_dir(tmp_path / "data", default_workspace_path=ws1)
    app = create_app(config=cfg, model_factory=_Factory())

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            s1_auto = (
                await client.post(
                    "/api/sessions",
                    json={"workspace_path": str(ws1), "mode": "auto", "title": "Primary Auto"},
                )
            ).json()
            s2_same_auto = (
                await client.post(
                    "/api/sessions",
                    json={"workspace_path": str(ws1), "mode": "auto", "title": "Second Auto"},
                )
            ).json()

            # Both Auto sessions on the same folder start & stream concurrently (zero run-start 409)
            t0 = time.perf_counter()
            res1, res2 = await asyncio.gather(
                client.post(
                    f"/api/sessions/{s1_auto['id']}/messages/stream",
                    headers=_headers(),
                    json={"content": "PROMPT_A auto", "mode": "auto", "pinned_skills": []},
                ),
                client.post(
                    f"/api/sessions/{s2_same_auto['id']}/messages/stream",
                    headers=_headers(),
                    json={"content": "PROMPT_B auto", "mode": "auto", "pinned_skills": []},
                ),
            )
            elapsed = time.perf_counter() - t0
            assert res1.status_code == 200
            assert res2.status_code == 200
            assert elapsed < 0.85
            assert set(model.started_calls) == {"ALPHA", "BETA"}
            assert any(e == "done" for e, _ in _parse_sse(res1.text))
            assert any(e == "done" for e, _ in _parse_sse(res2.text))

            # Holding the lazy write lease blocks sibling revert with 409 WORKSPACE_BUSY
            harness = app.state.container.harness
            assert harness.try_acquire_workspace(ws1, s1_auto["id"]) is None
            try:
                detail2 = (await client.get(f"/api/sessions/{s2_same_auto['id']}")).json()
                first_msg_id = detail2["messages"][0]["id"]
                rev_conflict = await client.post(
                    f"/api/sessions/{s2_same_auto['id']}/revert",
                    json={"message_id": first_msg_id},
                )
                assert rev_conflict.status_code == 409
                assert rev_conflict.json()["error"]["code"] == "WORKSPACE_BUSY"
                assert "Primary Auto" in rev_conflict.json()["error"]["message"]
            finally:
                await harness.release_workspace(s1_auto["id"])
