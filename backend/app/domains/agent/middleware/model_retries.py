from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable

import httpx
import openai
from langchain.agents.middleware import AgentMiddleware
from langchain.agents.middleware.types import ModelRequest, ModelResponse

logger = logging.getLogger(__name__)
_TRANSIENT = (
    httpx.TimeoutException, httpx.ConnectError, openai.APITimeoutError,
    openai.APIConnectionError, openai.RateLimitError, openai.InternalServerError,
)


class ModelRetryMiddleware(AgentMiddleware):
    def __init__(self, *, max_retries: int = 2, base_delay_seconds: float = 0.5) -> None:
        self._max, self._delay = max_retries, base_delay_seconds

    async def awrap_model_call(
        self, request: ModelRequest, handler: Callable[[ModelRequest], Awaitable[ModelResponse]]
    ) -> ModelResponse:
        for attempt in range(self._max + 1):
            try:
                return await handler(request)
            except _TRANSIENT as exc:
                if attempt >= self._max:
                    raise
                logger.warning("Model retry %d/%d (%s)", attempt + 1, self._max, type(exc).__name__)
                if (wait := self._delay * (2**attempt)) > 0:
                    await asyncio.sleep(wait)
        raise AssertionError("unreachable")
