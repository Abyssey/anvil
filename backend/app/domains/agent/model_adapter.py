from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Mapping, Sequence
from typing import Any

import httpx
import openai
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.outputs import ChatGenerationChunk, ChatResult
from langchain_openai import ChatOpenAI

from backend.app.shared.errors import LLMUpstreamError
from backend.app.shared.llm_credentials import LLMCredentials

logger = logging.getLogger(__name__)
_THINK_OPEN, _THINK_CLOSE = "<think>", "</think>"
_HINTS = ("unsupported", "not supported", "unrecognized", "extra inputs", "invalid", "unknown")
_HTTP_TIMEOUT = httpx.Timeout(connect=15.0, read=300.0, write=30.0, pool=60.0)
_HTTP_LIMITS = httpx.Limits(max_connections=20, max_keepalive_connections=10)


def _extract_reasoning(obj: object) -> str | None:
    if isinstance(obj, Mapping):
        val = obj.get("reasoning_content")
    else:
        ex = getattr(obj, "model_extra", None)
        val = getattr(obj, "reasoning_content", None) or (
            ex.get("reasoning_content") if isinstance(ex, Mapping) else None
        )
    return val if isinstance(val, str) and val else None

def _strip_nl(text: str) -> str:
    return text[2:] if text.startswith("\r\n") else (text[1:] if text.startswith("\n") else text)

def _join_segments(segments: Sequence[tuple[str, str]]) -> tuple[str, str]:
    c = "".join(t for k, t in segments if k == "content")
    return c, "".join(t for k, t in segments if k == "reasoning")

def _chunk_from_segments(
    tpl: ChatGenerationChunk, segments: Sequence[tuple[str, str]], *, clone: bool
) -> ChatGenerationChunk:
    c_text, r_text = _join_segments(segments)
    msg = tpl.message.model_copy(deep=True) if clone else tpl.message.__class__(content=c_text)
    msg.content = c_text
    if r_text:
        prev = msg.additional_kwargs.get("reasoning_content")
        comb = f"{prev}{r_text}" if isinstance(prev, str) and prev else r_text
        msg.additional_kwargs["reasoning_content"] = comb
    return ChatGenerationChunk(message=msg, generation_info=tpl.generation_info if clone else None)


class _ThinkStreamSplitter:
    def __init__(self) -> None:
        self._in_think, self._buf, self._strip_nl = False, "", False

    def feed(self, text: str) -> list[tuple[str, str]]:
        if self._strip_nl and text:
            self._strip_nl, text = False, _strip_nl(text)
        if not text:
            return []
        self._buf += text
        out: list[tuple[str, str]] = []
        while self._buf:
            tag = _THINK_CLOSE if self._in_think else _THINK_OPEN
            kind = "reasoning" if self._in_think else "content"
            if (idx := self._buf.find(tag)) != -1:
                if idx > 0:
                    out.append((kind, self._buf[:idx]))
                after = self._buf[idx + len(tag) :]
                self._strip_nl = self._in_think and after == ""
                self._buf, self._in_think = _strip_nl(after), not self._in_think
                continue
            max_k = min(len(self._buf), len(tag) - 1)
            hold = next((k for k in range(max_k, 0, -1) if self._buf.endswith(tag[:k])), 0)
            if (safe := len(self._buf) - hold) > 0:
                out.append((kind, self._buf[:safe]))
                self._buf = self._buf[safe:]
            break
        return out

    def flush(self) -> list[tuple[str, str]]:
        rem, self._buf = self._buf, ""
        return [("reasoning" if self._in_think else "content", rem)] if rem else []


class ReasoningChatOpenAI(ChatOpenAI):
    def _log_fb(self, event: str, **extra: object) -> None:
        logger.info(event, extra={"event": event, "model": self.model_name, **extra})

    def _disable_rejected_params(self, exc: BaseException) -> bool:
        low, changed = str(exc).lower(), False
        if (
            isinstance(self.extra_body, Mapping) and "enable_thinking" in self.extra_body
            and ("enable_thinking" in low or "extra inputs" in low)
        ):
            eb = {k: v for k, v in self.extra_body.items() if k != "enable_thinking"}
            self.extra_body = eb or None
            self._log_fb("agent.enable_thinking_fallback")
            changed = True
        if any(tok in low for tok in _HINTS):
            for param in ("temperature", "top_p"):
                if getattr(self, param) is not None and param in low:
                    setattr(self, param, None)
                    self._log_fb("agent.sampling_param_fallback", param=param)
                    changed = True
            if self.stream_usage is True and ("stream_options" in low or "include_usage" in low):
                self.stream_usage = False
                self._log_fb("agent.stream_usage_fallback")
                changed = True
        return changed

    def _param_snapshot(self) -> tuple[bool, bool, bool, bool]:
        has_eb = isinstance(self.extra_body, Mapping) and "enable_thinking" in self.extra_body
        return (
            has_eb, self.temperature is not None, self.top_p is not None, self.stream_usage is True
        )

    def _should_retry_fallback(
        self, exc: BaseException, before: tuple[bool, bool, bool, bool]
    ) -> bool:
        if self._disable_rejected_params(exc):
            return True
        now = self._param_snapshot()
        return any(prev and not cur for prev, cur in zip(before, now, strict=True))

    async def _agenerate(self, *args: Any, **kwargs: Any) -> ChatResult:
        for attempt in range(5):
            snap = self._param_snapshot()
            try:
                return await super()._agenerate(*args, **kwargs)
            except openai.BadRequestError as exc:
                if attempt == 4 or not self._should_retry_fallback(exc, snap):
                    raise
        raise AssertionError("unreachable")

    async def _astream(
        self, *args: Any, stream_usage: bool | None = None, **kwargs: Any
    ) -> AsyncIterator[ChatGenerationChunk]:
        for attempt in range(5):
            snap = self._param_snapshot()
            emitted, eff = False, (False if self.stream_usage is False else stream_usage)
            splitter, saw_native, last = _ThinkStreamSplitter(), False, None
            try:
                async for chunk in super()._astream(*args, stream_usage=eff, **kwargs):
                    emitted, last = True, chunk
                    has_r = bool(chunk.message.additional_kwargs.get("reasoning_content"))
                    saw_native, c = saw_native or has_r, chunk.message.content
                    if saw_native or not isinstance(c, str) or not c:
                        yield chunk
                    else:
                        yield _chunk_from_segments(chunk, splitter.feed(c), clone=True)
                if not saw_native and last is not None and (tail := splitter.flush()):
                    yield _chunk_from_segments(last, tail, clone=False)
                return
            except openai.BadRequestError as exc:
                if attempt == 4 or emitted or not self._should_retry_fallback(exc, snap):
                    raise

    def _convert_chunk_to_generation_chunk(
        self, chunk: dict[str, Any], *args: Any
    ) -> ChatGenerationChunk | None:
        gen = super()._convert_chunk_to_generation_chunk(chunk, *args)
        choices = chunk.get("choices") or chunk.get("chunk", {}).get("choices", [])
        if (
            gen is not None and choices and isinstance(choices[0], Mapping)
            and (r := _extract_reasoning(choices[0].get("delta")))
        ):
            gen.message.additional_kwargs["reasoning_content"] = r
        return gen

    def _create_chat_result(
        self, response: dict[str, Any] | openai.BaseModel, *args: Any
    ) -> ChatResult:
        result = super()._create_chat_result(response, *args)
        raw_ch = response.get("choices") if isinstance(response, Mapping) else getattr(
            response, "choices", None
        )
        for idx, ch in enumerate(raw_ch or []):
            msg_obj = ch.get("message") if isinstance(ch, Mapping) else getattr(ch, "message", None)
            if idx < len(result.generations) and (r := _extract_reasoning(msg_obj)):
                result.generations[idx].message.additional_kwargs["reasoning_content"] = r
        for gen in result.generations:
            c, kw = gen.message.content, gen.message.additional_kwargs
            if not kw.get("reasoning_content") and isinstance(c, str) and _THINK_OPEN in c:
                sp = _ThinkStreamSplitter()
                gen.message.content, r_txt = _join_segments(sp.feed(c) + sp.flush())
                if r_txt.strip():
                    kw["reasoning_content"] = r_txt.strip()
        return result


class ModelFactory:
    def __init__(self, *, http_transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._http_transport = http_transport
        self._sync_client: httpx.Client | None = None
        self._async_client: httpx.AsyncClient | None = None
    def _get_sync_client(self) -> httpx.Client:
        if (c := getattr(self, "_sync_client", None)) is None or c.is_closed:
            def _drop_sync_cookies(_resp: httpx.Response) -> None:
                if (client := getattr(self, "_sync_client", None)) is not None and client.cookies:
                    client.cookies.clear()

            c = self._sync_client = httpx.Client(
                trust_env=False,
                timeout=_HTTP_TIMEOUT,
                limits=_HTTP_LIMITS,
                event_hooks={"response": [_drop_sync_cookies]},
            )
        return c
    def _get_async_client(self) -> httpx.AsyncClient:
        if (c := getattr(self, "_async_client", None)) is None or c.is_closed:
            tr = getattr(self, "_http_transport", None)

            async def _drop_async_cookies(_resp: httpx.Response) -> None:
                if (client := getattr(self, "_async_client", None)) is not None and client.cookies:
                    client.cookies.clear()

            c = self._async_client = httpx.AsyncClient(
                transport=tr,
                trust_env=False,
                timeout=_HTTP_TIMEOUT,
                limits=_HTTP_LIMITS,
                event_hooks={"response": [_drop_async_cookies]},
            )
        return c
    async def aclose(self) -> None:
        if (ac := getattr(self, "_async_client", None)) is not None and not ac.is_closed:
            await ac.aclose()
        if (sc := getattr(self, "_sync_client", None)) is not None and not sc.is_closed:
            sc.close()

    def build(self, creds: LLMCredentials, *, disable_thinking: bool = False) -> BaseChatModel:
        eb: dict[str, Any] | None = None
        if disable_thinking:
            if creds.enable_thinking:
                eb = {"enable_thinking": False}
        elif creds.enable_thinking:
            eb = {"enable_thinking": True}
        return ReasoningChatOpenAI(
            model=creds.model, base_url=creds.base_url, api_key=creds.api_key,  # type: ignore[arg-type]
            temperature=0.2, top_p=0.85, max_retries=0, streaming=True, stream_usage=True,
            extra_body=eb, profile={"max_input_tokens": creds.effective_context_window},
            http_client=self._get_sync_client(),
            http_async_client=self._get_async_client(),
        )

    async def ping_llm(self, creds: LLMCredentials) -> dict[str, object]:
        headers = {"Authorization": f"Bearer {creds.api_key}"}
        client, base = self._get_async_client(), creds.base_url
        try:
            resp = await client.get(f"{base}/models", headers=headers, timeout=10.0)
            if resp.status_code in {404, 405}:
                body = {
                    "model": creds.model,
                    "messages": [{"role": "user", "content": "ping"}], "max_tokens": 1,
                }
                resp = await client.post(
                    f"{base}/chat/completions", headers=headers, json=body, timeout=10.0
                )
        except httpx.HTTPError as exc:
            ename = type(exc).__name__
            info = {"event": "llm.ping_failed", "base_url": base, "model": creds.model}
            logger.warning("llm.ping_failed", extra={**info, "error_type": ename})
            msg = creds.redact_secrets(f"Failed to connect to {base}: {ename}")
            raise LLMUpstreamError(msg) from exc
        if resp.status_code >= 400:
            snip = creds.redact_secrets(resp.text[:240].strip())
            info = {"event": "llm.ping_http_error", "base_url": base, "model": creds.model}
            logger.warning("llm.ping_http_error", extra={**info, "status_code": resp.status_code})
            msg = f"LLM endpoint returned HTTP {resp.status_code}{f': {snip}' if snip else ''}"
            raise LLMUpstreamError(msg, details={"status_code": resp.status_code})
        return {"ok": True, "base_url": base, "model": creds.model}
