from __future__ import annotations

import logging
import os
import re
import time
import uuid
from collections.abc import Callable
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import FastAPI, Header, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from backend.app.shared import errors as err
from backend.app.shared.llm_credentials import LLMCredentials, parse_bool_flag, parse_positive_int
from backend.app.shared.logging import bind_log_context, get_request_id

logger = logging.getLogger(__name__)
_SAFE_REQ_ID = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
_SEC_HEADERS = (
    (b"x-content-type-options", b"nosniff"),
    (b"x-frame-options", b"DENY"),
    (b"content-security-policy", b"frame-ancestors 'none'"),
)
_MUTATING = frozenset({"POST", "PUT", "PATCH", "DELETE"})

def _err_json(
    status: int, code: str, msg: str,
    details: dict[str, object] | None = None, headers: dict[str, str] | None = None,
) -> JSONResponse:
    body = err.ErrorResponse(
        error=err.ErrorDetail(code=code, message=msg, details=details)
    ).model_dump()
    return JSONResponse(status_code=status, content=body, headers=headers)
def _log_http(fn: Callable[..., None], event: str, status: int, path: str, **kw: object) -> None:
    fn(event, extra={"event": event, "status_code": status, "path": path, **kw})
def _hdr_pairs(scope: Scope) -> list[tuple[str, str]]:
    return [
        (k.decode("latin-1").lower(), v.decode("latin-1").strip())
        for k, v in (scope.get("headers") or ())
    ]
def extract_llm_credentials(
    x_llm_base_url: Annotated[str | None, Header(alias="X-LLM-Base-Url")] = None,
    x_llm_model: Annotated[str | None, Header(alias="X-LLM-Model")] = None,
    x_llm_api_key: Annotated[str | None, Header(alias="X-LLM-Api-Key")] = None,
    x_llm_enable_thinking: Annotated[str | None, Header(alias="X-LLM-Enable-Thinking")] = None,
    x_llm_context_window: Annotated[str | None, Header(alias="X-LLM-Context-Window")] = None,
) -> LLMCredentials:
    if not x_llm_base_url or not x_llm_model or not x_llm_api_key:
        raise err.LLMSettingsRequiredError()
    return LLMCredentials(
        base_url=x_llm_base_url, model=x_llm_model, api_key=x_llm_api_key,
        enable_thinking=parse_bool_flag(x_llm_enable_thinking, default=True),
        context_window=parse_positive_int(x_llm_context_window),
    )
def register_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(err.DomainError)
    async def _domain(request: Request, exc: err.DomainError) -> JSONResponse:
        fn = logger.warning if exc.status_code >= 500 else logger.info
        _log_http(fn, "http.domain_error", exc.status_code, request.url.path, error_code=exc.code)
        return JSONResponse(status_code=exc.status_code, content=exc.to_payload())
    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError) -> JSONResponse:
        errs = [
            {
                "loc": [str(p) for p in e.get("loc", ())],
                "type": str(e.get("type") or "validation_error"),
            }
            for e in exc.errors()
        ]
        _log_http(logger.warning, "http.validation_error", 422, request.url.path, errors=errs)
        return _err_json(422, "VALIDATION_ERROR", "Request validation failed.", {"errors": errs})
    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception) -> JSONResponse:
        sr = getattr(request.state, "request_id", None)
        ss = getattr(request.state, "_active_secrets", ())
        req_id = (
            get_request_id() or (sr if isinstance(sr, str) else None)
            or _extract_headers(request.scope)[0]
        )
        with bind_log_context(request_id=req_id, secrets=ss if isinstance(ss, tuple) else ()):
            extra = {
                "event": "http.unhandled_error", "status_code": 500,
                "path": request.url.path, "error_type": type(exc).__name__,
            }
            logger.exception("http.unhandled_error", exc_info=exc, extra=extra)
        return _err_json(
            500, "INTERNAL_SERVER_ERROR", "An unexpected internal server error occurred.",
            {"request_id": req_id}, {"X-Request-ID": req_id},
        )
def _extract_headers(scope: Scope) -> tuple[str, tuple[str, ...]]:
    req_id: str | None = None
    secrets: list[str] = []
    for k, v in _hdr_pairs(scope):
        if k == "x-request-id" and _SAFE_REQ_ID.fullmatch(v):
            req_id = v
        elif k == "x-llm-api-key" and v:
            secrets.append(v)
        elif k == "authorization" and v.lower().startswith("bearer ") and v[7:].strip():
            secrets.append(v[7:].strip())
    return req_id or uuid.uuid4().hex[:16], tuple(secrets)
def attach_security_middlewares(app: FastAPI) -> None:
    if allowed := [h.strip() for h in os.environ.get("ALLOWED_HOSTS", "").split(",") if h.strip()]:
        app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed)
def _is_cross_origin(scope: Scope) -> bool:
    method = str(scope.get("method") or "GET").upper()
    if method not in _MUTATING or not str(scope.get("path") or "/").startswith("/api/"):
        return False
    hdrs = dict(_hdr_pairs(scope))
    origin, host = hdrs.get("origin"), (hdrs.get("host") or "").lower()
    if not origin:
        return False
    if origin.lower() == "null":
        return True
    raw_allowed = os.environ.get("ALLOWED_ORIGINS", "")
    if origin.lower() in {o.strip().lower() for o in raw_allowed.split(",") if o.strip()}:
        return False
    netloc = urlsplit(origin).netloc.lower()
    return not netloc or not host or netloc != host
async def _close_sse_gens(state: object) -> None:
    sse = state.get("_sse_stream_generators") if isinstance(state, dict) else None
    for gen in sse if isinstance(sse, list) else ():
        aclose = getattr(gen, "aclose", None)
        if not getattr(gen, "ag_running", False) and callable(aclose):
            try:
                await aclose()
            except Exception:
                logger.debug("http.sse_gen_cleanup_failed", exc_info=True)
class RequestLoggingMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app
    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        req_id, secrets = _extract_headers(scope)
        state = scope.setdefault("state", {})
        if isinstance(state, dict):
            state["request_id"], state["_active_secrets"] = req_id, secrets
        method, path = str(scope.get("method") or "GET"), str(scope.get("path") or "/")
        status_code, start = 500, time.perf_counter()
        async def _send(message: Message) -> None:
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = int(message.get("status", 500))
                hdrs = list(message.get("headers") or [])
                seen = {k.lower() for k, _ in hdrs}
                req_hdr = (b"x-request-id", req_id.encode("latin-1"))
                hdrs.extend((k, v) for k, v in (req_hdr, *_SEC_HEADERS) if k not in seen)
                message = {**message, "headers": hdrs}
            await send(message)
        with bind_log_context(request_id=req_id, secrets=secrets):
            try:
                if _is_cross_origin(scope):
                    msg = "Cross-origin state-changing API requests are forbidden."
                    await _err_json(403, "CROSS_ORIGIN_FORBIDDEN", msg)(scope, receive, _send)
                    return
                await self.app(scope, receive, _send)
            finally:
                await _close_sse_gens(state)
                fn = logger.debug if path.startswith("/assets/") else logger.info
                ms = round((time.perf_counter() - start) * 1000.0, 2)
                _log_http(fn, "http.request", status_code, path, method=method, duration_ms=ms)
