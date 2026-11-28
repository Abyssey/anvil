"""Unit tests for OpenAI-compatible ReasoningChatOpenAI and ModelFactory."""

from __future__ import annotations

from langchain_core.messages import AIMessageChunk

from backend.app.domains.agent.model_adapter import ModelFactory, ReasoningChatOpenAI
from backend.app.shared.llm_credentials import LLMCredentials


def test_model_factory_builds_reasoning_chat_openai_with_no_sdk_retries_and_no_env_proxy() -> None:
    creds = LLMCredentials(
        base_url="http://localhost:8001/v1",
        model="qwen3.8-flash",
        api_key="sk-local-test-key",
        enable_thinking=True,
    )
    model = ModelFactory().build(creds)
    assert isinstance(model, ReasoningChatOpenAI)
    assert model.max_retries == 0
    assert model.model_name == "qwen3.8-flash"
    assert model.temperature == 0.2
    assert model.top_p == 0.85
    assert model.stream_usage is True
    assert model.extra_body == {"enable_thinking": True}
    assert model.http_client is not None
    assert model.http_async_client is not None
    assert model.http_client.trust_env is False
    assert model.http_async_client.trust_env is False


def test_model_factory_omits_enable_thinking_when_disabled() -> None:
    creds = LLMCredentials(
        base_url="https://api.openai.com/v1",
        model="gpt-4.1-mini",
        api_key="sk-test-key-123",
        enable_thinking=False,
    )
    model = ModelFactory().build(creds)
    assert isinstance(model, ReasoningChatOpenAI)
    assert not model.extra_body


def test_reasoning_chat_openai_preserves_streaming_and_non_streaming_reasoning_content() -> None:
    creds = LLMCredentials(
        base_url="http://localhost:8001/v1",
        model="qwen3.8-flash",
        api_key="sk-local-test-key",
        enable_thinking=True,
    )
    model = ModelFactory().build(creds)
    assert isinstance(model, ReasoningChatOpenAI)

    chunk = {
        "id": "chatcmpl-1",
        "choices": [
            {
                "index": 0,
                "delta": {
                    "role": "assistant",
                    "content": "",
                    "reasoning_content": "Step 1: inspect",
                },
                "finish_reason": None,
            }
        ],
    }
    gen_chunk = model._convert_chunk_to_generation_chunk(chunk, AIMessageChunk, None)
    assert gen_chunk is not None
    assert gen_chunk.message.additional_kwargs.get("reasoning_content") == "Step 1: inspect"

    response = {
        "id": "chatcmpl-2",
        "model": "qwen3.8-flash",
        "choices": [
            {
                "index": 0,
                "message": {
                    "role": "assistant",
                    "content": "Final answer.",
                    "reasoning_content": "Step 2: verify",
                },
                "finish_reason": "stop",
            }
        ],
    }
    result = model._create_chat_result(response)
    reasoning = result.generations[0].message.additional_kwargs.get("reasoning_content")
    assert reasoning == "Step 2: verify"


async def test_reasoning_chat_openai_falls_back_when_provider_rejects_enable_thinking() -> None:
    import json

    import httpx

    calls: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content.decode("utf-8"))
        calls.append(payload)
        if "enable_thinking" in payload:
            return httpx.Response(
                400,
                json={
                    "error": {
                        "message": "Unrecognized request argument supplied: enable_thinking",
                        "type": "invalid_request_error",
                    }
                },
            )
        if payload.get("stream"):
            sse = (
                'data: {"id":"c1","object":"chat.completion.chunk","model":"qwen3.8-flash",'
                '"choices":[{"index":0,"delta":{"role":"assistant","content":"Stream ok"},'
                '"finish_reason":null}]}\n\n'
                'data: {"id":"c1","object":"chat.completion.chunk","model":"qwen3.8-flash",'
                '"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'
                "data: [DONE]\n\n"
            )
            return httpx.Response(
                200,
                headers={"content-type": "text/event-stream"},
                content=sse.encode("utf-8"),
            )
        return httpx.Response(
            200,
            json={
                "id": "c0",
                "object": "chat.completion",
                "created": 1700000000,
                "model": "qwen3.8-flash",
                "choices": [
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": "Invoke ok"},
                        "finish_reason": "stop",
                    }
                ],
            },
        )

    transport = httpx.MockTransport(handler)
    non_stream_model = ReasoningChatOpenAI(
        model="qwen3.8-flash",
        base_url="http://localhost:8001/v1",
        api_key="sk-test-key",  # type: ignore[arg-type]
        max_retries=0,
        streaming=False,
        extra_body={"enable_thinking": True},
        http_client=httpx.Client(trust_env=False),
        http_async_client=httpx.AsyncClient(transport=transport, trust_env=False),
    )
    msg = await non_stream_model.ainvoke("hello")
    assert msg.content == "Invoke ok"
    assert len(calls) == 2
    assert "enable_thinking" in calls[0]
    assert "enable_thinking" not in calls[1]

    stream_model = ReasoningChatOpenAI(
        model="qwen3.8-flash",
        base_url="http://localhost:8001/v1",
        api_key="sk-test-key",  # type: ignore[arg-type]
        max_retries=0,
        streaming=True,
        extra_body={"enable_thinking": True},
        http_client=httpx.Client(trust_env=False),
        http_async_client=httpx.AsyncClient(transport=transport, trust_env=False),
    )
    streamed = "".join(
        c.content
        for c in [chunk async for chunk in stream_model.astream("hello again")]
        if isinstance(c.content, str)
    )
    assert streamed == "Stream ok"
    assert len(calls) == 4
    assert "enable_thinking" in calls[2]
    assert "enable_thinking" not in calls[3]
    assert stream_model.extra_body is None


async def test_reasoning_chat_openai_falls_back_on_rejected_temperature_or_top_p() -> None:
    import json

    import httpx

    calls: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content.decode("utf-8"))
        calls.append(payload)
        if "temperature" in payload or "top_p" in payload:
            bad_param = "temperature" if "temperature" in payload else "top_p"
            return httpx.Response(
                400,
                json={
                    "error": {
                        "message": (
                            f"Unsupported parameter: '{bad_param}' is not supported "
                            "with this model."
                        ),
                        "type": "invalid_request_error",
                        "param": bad_param,
                    }
                },
            )
        sse = (
            'data: {"id":"c2","object":"chat.completion.chunk","model":"o3-mini",'
            '"choices":[{"index":0,"delta":{"role":"assistant","content":"Fallback ok"},'
            '"finish_reason":null}]}\n\n'
            'data: {"id":"c2","object":"chat.completion.chunk","model":"o3-mini",'
            '"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse.encode("utf-8"),
        )

    creds = LLMCredentials(
        base_url="http://localhost:8001/v1",
        model="o3-mini",
        api_key="sk-test-key",
        enable_thinking=False,
    )
    factory = ModelFactory(http_transport=httpx.MockTransport(handler))
    model = factory.build(creds)
    chunks = [chunk async for chunk in model.astream("check fallback")]
    streamed = "".join(c.content for c in chunks if isinstance(c.content, str))
    assert streamed == "Fallback ok"
    assert model.temperature is None  # type: ignore[attr-defined]
    assert model.top_p is None  # type: ignore[attr-defined]


async def test_reasoning_chat_openai_falls_back_on_rejected_stream_options() -> None:
    import json

    import httpx

    calls: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content.decode("utf-8"))
        calls.append(payload)
        if "stream_options" in payload:
            return httpx.Response(
                400,
                json={
                    "error": {
                        "message": "Extra inputs are not permitted: stream_options",
                        "type": "invalid_request_error",
                    }
                },
            )
        sse = (
            'data: {"id":"c3","object":"chat.completion.chunk","model":"qwen-legacy",'
            '"choices":[{"index":0,"delta":{"role":"assistant","content":"Legacy stream ok"},'
            '"finish_reason":null}]}\n\n'
            'data: {"id":"c3","object":"chat.completion.chunk","model":"qwen-legacy",'
            '"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse.encode("utf-8"),
        )

    creds = LLMCredentials(
        base_url="http://localhost:8001/v1",
        model="qwen-legacy",
        api_key="sk-test-key",
        enable_thinking=False,
    )
    factory = ModelFactory(http_transport=httpx.MockTransport(handler))
    model = factory.build(creds)
    chunks = [chunk async for chunk in model.astream("hello legacy")]
    streamed = "".join(c.content for c in chunks if isinstance(c.content, str))
    assert streamed == "Legacy stream ok"
    assert model.stream_usage is False  # type: ignore[attr-defined]


async def test_model_factory_ping_llm_falls_back_and_redacts_api_key() -> None:
    import httpx
    import pytest

    from backend.app.shared.errors import LLMUpstreamError

    seen_paths: list[tuple[str, str]] = []

    def fallback_handler(request: httpx.Request) -> httpx.Response:
        seen_paths.append((request.method, request.url.path))
        if request.url.path.endswith("/models"):
            return httpx.Response(404, json={"error": {"message": "models endpoint disabled"}})
        if request.url.path.endswith("/chat/completions"):
            return httpx.Response(
                200,
                json={
                    "id": "chatcmpl-ping",
                    "object": "chat.completion",
                    "choices": [
                        {
                            "index": 0,
                            "message": {"role": "assistant", "content": "ok"},
                            "finish_reason": "stop",
                        }
                    ],
                },
            )
        return httpx.Response(500)

    creds = LLMCredentials(
        base_url="http://localhost:8001/v1",
        model="qwen3.8-flash",
        api_key="sk-ultra-secret-999",
    )
    factory = ModelFactory(http_transport=httpx.MockTransport(fallback_handler))
    res = await factory.ping_llm(creds)
    assert res == {"ok": True, "base_url": "http://localhost:8001/v1", "model": "qwen3.8-flash"}
    assert seen_paths == [("GET", "/v1/models"), ("POST", "/v1/chat/completions")]

    def auth_error_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            401,
            json={"error": {"message": "Invalid bearer token sk-ultra-secret-999"}},
        )

    err_factory = ModelFactory(http_transport=httpx.MockTransport(auth_error_handler))
    with pytest.raises(LLMUpstreamError) as exc_info:
        await err_factory.ping_llm(creds)
    assert "401" in exc_info.value.message
    assert "sk-ultra-secret-999" not in exc_info.value.message
    assert "[REDACTED]" in exc_info.value.message
