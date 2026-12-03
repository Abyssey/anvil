"""Unit tests for context window inference, token estimation, and conversation compaction."""

from __future__ import annotations

from typing import Any

import pytest
from langchain_core.callbacks import CallbackManagerForLLMRun
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import Field

from backend.app.domains.agent.compaction import (
    compact_conversation_history,
    estimate_text_tokens,
    format_transcript_for_compaction,
)
from backend.app.domains.agent.model_adapter import ModelFactory, ReasoningChatOpenAI
from backend.app.shared.llm_credentials import (
    LLMCredentials,
    infer_context_window,
    parse_positive_int,
)


class _StubSummaryChatModel(BaseChatModel):
    reply_text: str
    calls: list[list[BaseMessage]] = Field(default_factory=list)

    @property
    def _llm_type(self) -> str:
        return "stub-summary"

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        self.calls.append(messages)
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content=self.reply_text))])


def test_context_window_inference_and_override() -> None:
    assert infer_context_window("gemini-2.5-pro") == 1_000_000
    assert infer_context_window("claude-3-7-sonnet") == 200_000
    assert infer_context_window("gpt-5") == 200_000
    assert infer_context_window("qwen3.8-flash") == 128_000
    assert parse_positive_int("65536") == 65536
    assert parse_positive_int("128") is None
    assert parse_positive_int("abc") is None

    creds = LLMCredentials(
        base_url="http://localhost:8001/v1",
        model="qwen3.8-flash",
        api_key="sk-local-test-key",
        context_window=65536,
    )
    assert creds.effective_context_window == 65536
    model = ModelFactory().build(creds)
    assert isinstance(model, ReasoningChatOpenAI)
    assert isinstance(model.profile, dict)
    assert model.profile["max_input_tokens"] == 65536


def test_estimate_tokens_and_transcript_truncation() -> None:
    assert estimate_text_tokens("") == 0
    assert estimate_text_tokens("hello") >= 1
    assert estimate_text_tokens("안녕하세요 테스트입니다") > estimate_text_tokens("hi")

    long_msgs = [("user", f"line-{i}: " + ("x" * 2000)) for i in range(40)]
    formatted = format_transcript_for_compaction(long_msgs, max_chars=6000)
    assert len(formatted) <= 6100
    assert "[user]" in formatted
    assert "중략" in formatted


@pytest.mark.asyncio
async def test_compact_conversation_history_preserves_focus_and_falls_back_on_empty() -> None:
    stub = _StubSummaryChatModel(
        reply_text=(
            "## 세션 목표 (Session Intent)\nJWT 리팩터링\n"
            "## 핵심 결정 및 맥락 (Key Decisions & Context)\nHS256 유지\n"
            "## 수정된 파일 및 산출물 (Modified Files & Artifacts)\n- backend/auth.py\n"
            "## 검증 상태 및 다음 단계 (Verification & Next Steps)\npytest 통과"
        )
    )
    outcome = await compact_conversation_history(
        stub,
        [("user", "auth.py 리팩터링해줘"), ("assistant", "backend/auth.py를 수정했습니다.")],
        focus="JWT 예외 처리 유지",
        before_tokens_hint=9500,
    )
    assert outcome.before_tokens == 9500
    assert outcome.after_tokens < outcome.before_tokens
    assert outcome.compacted_messages == 2
    assert outcome.focus == "JWT 예외 처리 유지"
    assert "JWT 리팩터링" in outcome.summary
    assert "JWT 예외 처리 유지" in str(stub.calls[0][1].content)

    empty_stub = _StubSummaryChatModel(reply_text="   ")
    fallback = await compact_conversation_history(
        empty_stub,
        [("user", "첫 번째 목표"), ("assistant", "완료")],
    )
    assert "첫 번째 목표" in fallback.summary
    assert fallback.compacted_messages == 2
