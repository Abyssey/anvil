from __future__ import annotations

import hashlib
from dataclasses import dataclass
from urllib.parse import parse_qsl, urlsplit

from backend.app.shared.errors import LLMSettingsRequiredError
from backend.app.shared.logging import redact_text

_SENSITIVE_QUERY = frozenset(
    {"api_key", "apikey", "key", "token", "access_token", "secret", "password"}
)


def parse_bool_flag(raw: str | None, *, default: bool = True) -> bool:
    v = (raw or "").strip().lower()
    if v in {"1", "true", "yes", "on"}:
        return True
    return False if v in {"0", "false", "no", "off"} else default

@dataclass(frozen=True)
class LLMCredentials:
    base_url: str
    model: str
    api_key: str
    enable_thinking: bool = True

    def __post_init__(self) -> None:
        url = self.base_url.strip().rstrip("/")
        for sfx in ("/chat/completions", "/models"):
            if url.lower().endswith(sfx):
                url = url[: -len(sfx)].rstrip("/")
                break
        model, key = self.model.strip(), self.api_key.strip()
        if not url or not model or not key:
            raise LLMSettingsRequiredError()
        if any(ch in url for ch in ("\r", "\n", "\x00")):
            raise LLMSettingsRequiredError("Endpoint URL contains invalid control characters.")
        parsed = urlsplit(url)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            raise LLMSettingsRequiredError("Endpoint URL must use http(s):// with a valid host.")
        if parsed.username or parsed.password:
            raise LLMSettingsRequiredError("Endpoint URL must not embed credentials.")
        if any(k.lower() in _SENSITIVE_QUERY for k, _ in parse_qsl(parsed.query, True)):
            raise LLMSettingsRequiredError("Endpoint URL must not embed API keys in query params.")
        object.__setattr__(self, "base_url", url)
        object.__setattr__(self, "model", model)
        object.__setattr__(self, "api_key", key)

    def __repr__(self) -> str:
        return (
            f"LLMCredentials(base_url={self.base_url!r}, model={self.model!r}, "
            f"api_key='***', enable_thinking={self.enable_thinking!r})"
        )

    __str__ = __repr__

    def cache_fingerprint(self) -> str:
        digest = hashlib.sha256(self.api_key.encode("utf-8")).hexdigest()[:16]
        return f"{self.base_url}|{self.model}|{self.enable_thinking}|{digest}"

    def redact_secrets(self, text: str) -> str:
        cleaned = redact_text(text, extra_secrets=(self.api_key,))
        return cleaned.replace(self.api_key, "[REDACTED]") if len(self.api_key) >= 4 else cleaned
