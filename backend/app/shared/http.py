"""FastAPI HTTP adapters: header credential extraction, exception handlers, and request logging."""

from __future__ import annotations

import logging
import os
import re
import time
import uuid
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import FastAPI, Header, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from backend.app.shared.errors import (
    DomainError,
    ErrorDetail,
    ErrorResponse,
    LLMSettingsRequiredError,
)
from backend.app.shared.llm_credentials import LLMCredentials, parse_bool_flag
from backend.app.shared.logging import bind_log_context, get_request_id

logger = logging.getLogger(__name__)

_SAFE_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


def extract_llm_credentials(
    x_llm_base_url: Annotated[str | None, Header(alias="X-LLM-Base-Url")] = None,
    x_llm_model: Annotated[str | None, Header(alias="X-LLM-Model")] = None,
    x_llm_api_key: Annotated[str | None, Header(alias="X-LLM-Api-Key")] = None,
    x_llm_enable_thinking: Annotated[str | None, Header(alias="X-LLM-Enable-Thinking")] = None,
) -> LLMCredentials:
    """Parse and validate mandatory LLM settings from request headers."""
    if not x_llm_base_url or not x_llm_model or not x_llm_api_key:
        raise LLMSettingsRequiredError()
    return LLMCredentials(
        base_url=x_llm_base_url,
        model=x_llm_model,
        api_key=x_llm_api_key,
        enable_thinking=parse_bool_flag(x_llm_enable_thinking, default=True),
    )


def register_exception_handlers(app: FastAPI) -> None:
    """Register centralized HTTP exception handlers with secret-safe structured logging."""

    @app.exception_handler(DomainError)
    async def _handle_domain_error(request: Request, exc: DomainError) -> JSONResponse:
        log_fn = logger.warning if exc.status_code >= 500 else logger.info
        log_fn(
            "http.domain_error",
            extra={
                "event": "http.domain_error",
                "error_code": exc.code,
                "status_code": exc.status_code,
                "path": request.url.path,
            },
        )
        return JSONResponse(status_code=exc.status_code, content=exc.to_payload())

    @app.exception_handler(RequestValidationError)
    async def _handle_validation_error(
        request: Request,
        exc: RequestValidationError,
    ) -> JSONResponse:
        # Log ONLY field loc and error type — never raw input values (could contain secrets).
        safe_errors = [
            {
                "loc": [str(part) for part in err.get("loc", ())],
                "type": str(err.get("type") or "validation_error"),
            }
            for err in exc.errors()
        ]
        logger.warning(
            "http.validation_error",
            extra={
                "event": "http.validation_error",
                "status_code": 422,
                "path": request.url.path,
                "errors": safe_errors,
            },
        )
        payload = ErrorResponse(
            error=ErrorDetail(
                code="VALIDATION_ERROR",
                message="Request validation failed.",
                details={"errors": safe_errors},
            )
        ).model_dump()
        return JSONResponse(status_code=422, content=payload)

    @app.exception_handler(Exception)
    async def _handle_unhandled_error(request: Request, exc: Exception) -> JSONResponse:
        state_req_id = getattr(request.state, "request_id", None)
        state_secrets = getattr(request.state, "_active_secrets", ())
        req_id = (
            get_request_id()
            or (state_req_id if isinstance(state_req_id, str) else None)
            or _extract_request_headers(request.scope)[0]
        )
        secrets = state_secrets if isinstance(state_secrets, tuple) else ()
        with bind_log_context(request_id=req_id, secrets=secrets):
            logger.exception(
                "http.unhandled_error",
                exc_info=(type(exc), exc, exc.__traceback__),
                extra={
                    "event": "http.unhandled_error",
                    "status_code": 500,
                    "path": request.url.path,
                    "error_type": type(exc).__name__,
                },
            )
        payload = ErrorResponse(
            error=ErrorDetail(
                code="INTERNAL_SERVER_ERROR",
                message="An unexpected internal server error occurred.",
                details={"request_id": req_id},
            )
        ).model_dump()
        return JSONResponse(
            status_code=500,
            content=payload,
            headers={"X-Request-ID": req_id},
        )


def _extract_request_headers(scope: Scope) -> tuple[str, tuple[str, ...]]:
    """Extract safe X-Request-ID and any active secret header values for redaction."""
    request_id: str | None = None
    secrets: list[str] = []
    for raw_name, raw_val in scope.get("headers") or ():
        name = raw_name.decode("latin-1").lower()
        if name == "x-request-id":
            candidate = raw_val.decode("latin-1").strip()
            if _SAFE_REQUEST_ID_RE.fullmatch(candidate):
                request_id = candidate
        elif name == "x-llm-api-key":
            secret = raw_val.decode("latin-1").strip()
            if secret:
                secrets.append(secret)
        elif name == "authorization":
            auth_val = raw_val.decode("latin-1").strip()
            if auth_val.lower().startswith("bearer "):
                token = auth_val[7:].strip()
                if token:
                    secrets.append(token)
    return request_id or uuid.uuid4().hex[:16], tuple(secrets)


_SECURITY_RESPONSE_HEADERS: tuple[tuple[bytes, bytes], ...] = (
    (b"x-content-type-options", b"nosniff"),
    (b"x-frame-options", b"DENY"),
    (b"content-security-policy", b"frame-ancestors 'none'"),
)
_MUTATING_METHODS: frozenset[str] = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def attach_security_middlewares(app: FastAPI) -> None:
    """Attach Starlette TrustedHostMiddleware (if configured) and Origin/Header protection."""
    raw_hosts = os.environ.get("ALLOWED_HOSTS", "").strip()
    if raw_hosts:
        allowed_hosts = [h.strip() for h in raw_hosts.split(",") if h.strip()]
        if allowed_hosts:
            app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed_hosts)


def _is_cross_origin_api_mutation(scope: Scope) -> bool:
    method = str(scope.get("method") or "GET").upper()
    path = str(scope.get("path") or "/")
    if method not in _MUTATING_METHODS or not path.startswith("/api/"):
        return False

    origin_val: str | None = None
    host_val: str | None = None
    for raw_name, raw_val in scope.get("headers") or ():
        name = raw_name.decode("latin-1").lower()
        if name == "origin":
            origin_val = raw_val.decode("latin-1").strip()
        elif name == "host":
            host_val = raw_val.decode("latin-1").strip().lower()

    if not origin_val:
        return False
    if origin_val.lower() == "null":
        return True

    raw_allowed = os.environ.get("ALLOWED_ORIGINS", "").strip()
    if raw_allowed:
        allowed_set = {o.strip().lower() for o in raw_allowed.split(",") if o.strip()}
        if origin_val.lower() in allowed_set:
            return False

    parsed_origin = urlsplit(origin_val)
    origin_netloc = parsed_origin.netloc.lower()
    if not origin_netloc or not host_val:
        return True
    return origin_netloc != host_val


class RequestLoggingMiddleware:
    """Streaming-safe ASGI middleware binding X-Request-ID, security headers, and Origin check."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request_id, active_secrets = _extract_request_headers(scope)
        state = scope.setdefault("state", {})
        if isinstance(state, dict):
            state["request_id"] = request_id
            state["_active_secrets"] = active_secrets
        method = str(scope.get("method") or "GET")
        path = str(scope.get("path") or "/")
        status_code = 500
        start = time.perf_counter()

        async def _send_with_headers(message: Message) -> None:
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = int(message.get("status", 500))
                headers = list(message.get("headers") or [])
                existing = {k.lower() for k, _ in headers}
                if b"x-request-id" not in existing:
                    headers.append((b"x-request-id", request_id.encode("latin-1")))
                for hdr_k, hdr_v in _SECURITY_RESPONSE_HEADERS:
                    if hdr_k not in existing:
                        headers.append((hdr_k, hdr_v))
                message = {**message, "headers": headers}
            await send(message)

        with bind_log_context(request_id=request_id, secrets=active_secrets):
            try:
                if _is_cross_origin_api_mutation(scope):
                    resp = JSONResponse(
                        status_code=403,
                        content=ErrorResponse(
                            error=ErrorDetail(
                                code="CROSS_ORIGIN_FORBIDDEN",
                                message="Cross-origin state-changing API requests are forbidden.",
                            )
                        ).model_dump(),
                    )
                    await resp(scope, receive, _send_with_headers)
                    return
                await self.app(scope, receive, _send_with_headers)
            finally:
                sse_gens = state.get("_sse_stream_generators") if isinstance(state, dict) else None
                if isinstance(sse_gens, list):
                    for gen in sse_gens:
                        if not getattr(gen, "ag_running", False):
                            aclose_fn = getattr(gen, "aclose", None)
                            if callable(aclose_fn):
                                try:
                                    await aclose_fn()
                                except Exception:
                                    logger.debug("http.sse_gen_cleanup_failed", exc_info=True)
                duration_ms = round((time.perf_counter() - start) * 1000.0, 2)
                log_fn = logger.debug if path.startswith("/assets/") else logger.info
                log_fn(
                    "http.request",
                    extra={
                        "event": "http.request",
                        "method": method,
                        "path": path,
                        "status_code": status_code,
                        "duration_ms": duration_ms,
                    },
                )
