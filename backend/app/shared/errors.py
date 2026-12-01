from __future__ import annotations

import os
import uuid
from pathlib import Path

from pydantic import BaseModel


class ErrorDetail(BaseModel):
    code: str
    message: str
    details: dict[str, object] | None = None
class ErrorResponse(BaseModel):
    error: ErrorDetail
class DomainError(Exception):
    status_code: int = 400
    code: str = "DOMAIN_ERROR"
    def __init__(
        self, message: str, status_code: int | None = None,
        code: str | None = None, details: dict[str, object] | None = None,
    ) -> None:
        super().__init__(message)
        if status_code is not None:
            self.status_code = status_code
        if code is not None:
            self.code = code
        self.message, self.details = message, details
    def to_payload(self) -> dict[str, object]:
        return ErrorResponse(
            error=ErrorDetail(code=self.code, message=self.message, details=self.details)
        ).model_dump()
class _KeyedError(DomainError):
    _fmt, _key = "", ""
    def __init__(self, val: str) -> None:
        super().__init__(self._fmt.format(val), details={self._key: val})
class LLMSettingsRequiredError(DomainError):
    status_code, code = 428, "LLM_SETTINGS_REQUIRED"
    def __init__(
        self, message: str = "Configure Endpoint URL, Model ID, and API Key in Settings."
    ) -> None:
        super().__init__(message)
class LLMUpstreamError(DomainError):
    status_code, code = 502, "LLM_UPSTREAM_ERROR"
class SessionNotFoundError(_KeyedError):
    status_code, code, _fmt, _key = 404, "SESSION_NOT_FOUND", "Session not found: {}", "session_id"
class ProjectNotFoundError(_KeyedError):
    status_code, code, _fmt, _key = 404, "PROJECT_NOT_FOUND", "Project not found: {}", "project_id"
class ArtifactNotFoundError(_KeyedError):
    status_code, code, _fmt, _key = 404, "ARTIFACT_NOT_FOUND", "Artifact not found: {}", "kind"
class InvalidWorkspaceError(DomainError):
    status_code, code = 400, "INVALID_WORKSPACE"
    def __init__(self, path: str, reason: str = "Workspace directory does not exist") -> None:
        super().__init__(f"{reason}: {path}", details={"workspace_path": path})
class PathEscapeError(_KeyedError):
    status_code, code = 403, "PATH_ESCAPE"
    _fmt, _key = "Path escapes workspace boundary: {}", "path"
class CommandBlockedError(DomainError):
    status_code, code = 403, "COMMAND_BLOCKED"
class InvalidInterruptResumeError(DomainError):
    status_code, code = 409, "INVALID_INTERRUPT_RESUME"
    def __init__(self, reason: str = "No pending approval interrupt for this session") -> None:
        super().__init__(reason)

def safe_child_dir(root: Path, child_id: str) -> Path:
    raw = child_id.strip()
    if not raw or any(c in raw for c in ("/", "\\", "\x00")) or raw in {".", ".."}:
        raise PathEscapeError(child_id)
    target = (root / raw).resolve()
    if not target.is_relative_to(root) or target == root:
        raise PathEscapeError(child_id)
    return target
def atomic_write(path: Path, data: bytes | str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.parent / f".{path.name}.{uuid.uuid4().hex[:8]}.tmp"
    try:
        tmp.write_bytes(data.encode("utf-8") if isinstance(data, str) else data)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
