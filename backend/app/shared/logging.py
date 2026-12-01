from __future__ import annotations

import json
import logging
import os
import re
import sys
import traceback
from collections.abc import Iterable, Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, datetime

_REQUEST_ID: ContextVar[str | None] = ContextVar("request_id", default=None)
_SESSION_ID: ContextVar[str | None] = ContextVar("session_id", default=None)
_RUN_MODE: ContextVar[str | None] = ContextVar("run_mode", default=None)
_SECRETS: ContextVar[tuple[str, ...]] = ContextVar("active_secrets", default=())
get_request_id, get_session_id = _REQUEST_ID.get, _SESSION_ID.get
get_run_mode, get_active_secrets = _RUN_MODE.get, _SECRETS.get
_MIN, _RED = 6, "[REDACTED]"
_AUTH_OTHER = r"(?i)(authorization\s*:\s*(?:basic|digest|token|apikey)\s+)(?!\[REDACTED\])\S+"
_KV_PAT = (
    r"(?i)(\\?['\"]?(?:x-llm-api-key|api[_-]?key|authorization|access_token|secret|password)"
    r"\\?['\"]?\s*[:=]\s*\\?['\"]?)"
    r"(?!(?:bearer|basic|digest|token|apikey)\s+)(?!\[REDACTED\])[^\s,'\"\\&};]+"
)
_SUBS = (
    (re.compile(r"(?i)(authorization\s*:\s*bearer\s+)\S+"), rf"\1{_RED}"),
    (re.compile(_AUTH_OTHER), rf"\1{_RED}"),
    (re.compile(r"(?i)(\bbearer\s+)(?!\[REDACTED\])[A-Za-z0-9._-]{6,}"), rf"\1{_RED}"),
    (re.compile(r"(?i)(https?://[^/\s:@]+:)([^@\s/]+)(@)"), rf"\1{_RED}\3"),
    (re.compile(_KV_PAT), rf"\1{_RED}"),
    (re.compile(r"\b(?:sk-|AIza|ghp_|gho_|xox[baprs]-)[A-Za-z0-9._-]{4,}"), _RED),
)
_SENSITIVE = frozenset({
    "x-llm-api-key", "x_llm_api_key", "api_key", "api-key", "apikey",
    "authorization", "access_token", "access-token", "secret", "password",
})
_STD_ATTRS = frozenset({
    "args", "asctime", "created", "exc_info", "exc_text", "filename", "funcName", "levelname",
    "levelno", "lineno", "message", "module", "msecs", "msg", "name", "pathname", "process",
    "processName", "relativeCreated", "stack_info", "taskName", "thread", "threadName",
})
_CTX_KEYS = ("request_id", "session_id", "mode")
_CONFIGURED = False

@contextmanager
def bind_log_context(
    *, request_id: str | None = None, session_id: str | None = None,
    mode: str | None = None, secrets: Iterable[str] = (),
) -> Iterator[None]:
    tokens: list[tuple[ContextVar[object], object]] = []
    for var, val in ((_REQUEST_ID, request_id), (_SESSION_ID, session_id), (_RUN_MODE, mode)):
        if val is not None:
            tokens.append((var, var.set(val)))  # type: ignore[arg-type]
    if inc := [s for s in secrets if isinstance(s, str) and len(s) >= _MIN]:
        m = tuple(dict.fromkeys((*_SECRETS.get(), *inc)))
        tokens.append((_SECRETS, _SECRETS.set(m)))  # type: ignore[arg-type]
    try:
        yield
    finally:
        for var, token in reversed(tokens):
            var.reset(token)  # type: ignore[arg-type]
def redact_text(text: str, extra_secrets: Iterable[str] = ()) -> str:
    if not text:
        return text
    secs = {s for s in (*_SECRETS.get(), *extra_secrets) if isinstance(s, str) and len(s) >= _MIN}
    for s in sorted(secs, key=len, reverse=True):
        text = text.replace(s, _RED)
    for pat, repl in _SUBS:
        text = pat.sub(repl, text)
    return text
def redact_value(val: object, extra_secrets: Iterable[str] = ()) -> object:
    if isinstance(val, str):
        return redact_text(val, extra_secrets)
    if isinstance(val, Mapping):
        return {
            str(k): (
                _RED if str(k).lower() in _SENSITIVE and v is not None
                else redact_value(v, extra_secrets)
            )
            for k, v in val.items()
        }
    if isinstance(val, list | set | frozenset):
        return [redact_value(v, extra_secrets) for v in val]
    if isinstance(val, tuple):
        return tuple(redact_value(v, extra_secrets) for v in val)
    if isinstance(val, int | float | bool) or val is None:
        return val
    return redact_text(str(val), extra_secrets)
class SecretRedactionFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        for attr, var in zip(_CTX_KEYS, (_REQUEST_ID, _SESSION_ID, _RUN_MODE), strict=True):
            if not getattr(record, attr, None):
                setattr(record, attr, var.get())
        try:
            rendered = record.getMessage()
        except Exception:
            rendered = f"{record.msg} {record.args}"
        record.msg, record.args = redact_text(rendered), ()
        if record.exc_info and record.exc_info != (None, None, None):
            tb = "".join(traceback.format_exception(*record.exc_info)).rstrip()
            record.exc_text, record.exc_info = redact_text(tb), None
        elif record.exc_text:
            record.exc_text = redact_text(record.exc_text)
        if record.stack_info:
            record.stack_info = redact_text(record.stack_info)
        d = record.__dict__
        for k in list(d):
            if k not in _STD_ATTRS and not k.startswith("_"):
                d[k] = _RED if k.lower() in _SENSITIVE and d[k] is not None else redact_value(d[k])
        return True
def _extras(rec: logging.LogRecord) -> dict[str, object]:
    return {
        k: v for k, v in rec.__dict__.items()
        if k not in _STD_ATTRS and k not in _CTX_KEYS and not k.startswith("_") and v is not None
    }
def _tb(fmt: logging.Formatter, rec: logging.LogRecord) -> str | None:
    if rec.exc_text:
        return rec.exc_text
    if rec.exc_info and rec.exc_info != (None, None, None):
        return redact_text(fmt.formatException(rec.exc_info))
    return None
class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, object] = {
            "ts": datetime.fromtimestamp(record.created, tz=UTC).isoformat(),
            "level": record.levelname, "logger": record.name, "msg": record.getMessage(),
            **{k: getattr(record, k, None) for k in _CTX_KEYS}, **_extras(record),
        }
        if tb := _tb(self, record):
            payload["traceback"] = tb
        if record.stack_info:
            payload["stack_info"] = record.stack_info
        return json.dumps(payload, default=str, ensure_ascii=False)
class ConsoleFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        ts = datetime.fromtimestamp(record.created, tz=UTC).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3]
        line = f"{ts}Z {record.levelname:<7} [{record.name}] {record.getMessage()}"
        ctx = [f"{k}={v}" for k in _CTX_KEYS if (v := getattr(record, k, None)) is not None]
        for k, v in _extras(record).items():
            s = json.dumps(v, default=str, ensure_ascii=False) if isinstance(v, dict | list) else v
            ctx.append(f"{k}={s}")
        if ctx:
            line = f"{line} | {' '.join(ctx)}"
        return "\n".join(p for p in (line, _tb(self, record), record.stack_info) if p)
def configure_logging(
    *, level: str | None = None, log_format: str | None = None, force: bool = False
) -> logging.Handler | None:
    global _CONFIGURED
    if _CONFIGURED and not force:
        return None
    lvl = (level or os.environ.get("LOG_LEVEL") or "INFO").strip().upper()
    target = v if isinstance(v := getattr(logging, lvl, None), int) else logging.INFO
    is_json = (log_format or os.environ.get("LOG_FORMAT") or "console").strip().lower() == "json"
    root = logging.getLogger()
    for h in [x for x in root.handlers if getattr(x, "_structured_log_handler", False)]:
        root.removeHandler(h)
    handler = logging.StreamHandler(sys.stderr)
    handler._structured_log_handler = True  # type: ignore[attr-defined]
    handler.setLevel(target)
    handler.setFormatter(JsonFormatter() if is_json else ConsoleFormatter())
    root.addHandler(handler)
    root.setLevel(target)
    for lg in (root, *(logging.getLogger(f"uvicorn{s}") for s in ("", ".error", ".access"))):
        for h in lg.handlers:
            if not any(isinstance(f, SecretRedactionFilter) for f in h.filters):
                h.addFilter(SecretRedactionFilter())
    for noisy in ("httpx", "httpcore", "openai", "aiosqlite", "watchfiles"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    _CONFIGURED = True
    return handler
