from __future__ import annotations

import os
import posixpath
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from contextvars import ContextVar
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING, Any

from langchain_core.messages import ToolMessage
from langgraph.prebuilt.tool_node import ToolCallRequest

from backend.app.domains.agent.shell_guard import ShellGuard
from backend.app.shared.errors import PathEscapeError

if TYPE_CHECKING:
    from backend.app.domains.agent.checkpoints import CheckpointCapture
    from backend.app.domains.agent.cjk_guard import CjkAllowance
    from backend.app.domains.agent.middleware.git_evidence import GitEvidenceTracker
    from backend.app.domains.agent.middleware.verification import VerificationTracker

WS_MUTATING_TOOLS = frozenset({"write_file", "edit_file", "delete"})
ALL_MUTATING_TOOLS = WS_MUTATING_TOOLS | {"execute"}
ASK_BLOCKED_TOOLS = ALL_MUTATING_TOOLS | {"write_todos"}
PLAN_PREAPPROVAL_BLOCKED_TOOLS = frozenset({"delete", "execute", "write_todos"})
WS_IGNORED = frozenset({
    ".git", "node_modules", ".venv", "__pycache__", "dist", ".data", ".pytest_cache"
})
CP_IGNORED = WS_IGNORED | {".mypy_cache", ".ruff_cache"}


def tool_name(t: object) -> str:
    if not isinstance(t, dict):
        return str(getattr(t, "name", ""))
    fn = t.get("function")
    return (
        fn["name"]
        if isinstance(fn, dict) and isinstance(fn.get("name"), str)
        else str(t.get("name") or "")
    )


def validate_safe_id(raw_id: str) -> str:
    clean = raw_id.strip()
    if not clean or "/" in clean or "\\" in clean or clean in {".", ".."}:
        raise PathEscapeError(raw_id)
    return clean

def resolve_confined(root: Path, rel_path: str, *, reject_root: bool = False) -> Path:
    clean = rel_path.strip().lstrip("/")
    if reject_root and not clean:
        raise PathEscapeError(rel_path)
    target = (root / clean).resolve()
    if not target.is_relative_to(root) or (reject_root and target == root):
        raise PathEscapeError(rel_path)
    return target

def resolve_lexical_confined(root: Path, rel_path: str) -> tuple[Path, str]:
    clean = rel_path.strip().replace("\\", "/").lstrip("/")
    if not clean or ".." in Path(clean).parts:
        raise PathEscapeError(rel_path)
    lexical = root / clean
    parent = lexical.parent.resolve()
    if not parent.is_relative_to(root) or (final := parent / lexical.name) == root:
        raise PathEscapeError(rel_path)
    return final, final.relative_to(root).as_posix()

def has_dotdot(path: str) -> bool:
    return ".." in PurePosixPath(path.strip().replace("\\", "/")).parts
def normalize_virtual_path(path: str) -> str:
    raw = path.strip().replace("\\", "/")
    if has_dotdot(raw):
        return raw
    norm = posixpath.normpath("/" + raw.lstrip("/"))
    return "/" if norm in {"", ".", "//"} else "/" + norm.lstrip("/")
def has_virtual_prefix(path: str, prefix: str) -> bool:
    if has_dotdot(path):
        return False
    clean, target = normalize_virtual_path(path), "/" + prefix.strip("/")
    return clean == target or clean.startswith(target + "/")
def is_non_workspace_virtual_path(path: str) -> bool:
    return any(has_virtual_prefix(path, p) for p in ("artifacts", "memories", "skills"))

def atomic_write(target: Path, data: bytes, *, mode: int | None = None) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.parent / f".{target.name}.{uuid.uuid4().hex[:8]}.tmp"
    try:
        tmp.write_bytes(data)
        if isinstance(mode, int) and mode > 0:
            os.chmod(tmp, mode)
        os.replace(tmp, target)
    finally:
        tmp.unlink(missing_ok=True)

def tool_err(request: ToolCallRequest, content: str) -> ToolMessage:
    tc = request.tool_call
    name, tc_id = str(tc.get("name") or "unknown"), str(tc.get("id") or "")
    return ToolMessage(content=content, name=name, tool_call_id=tc_id, status="error")


@dataclass(frozen=True)
class RunCatalog:
    session_id: str
    workspace_path: Path
    mode: str
    artifacts_dir: Path
    shell_guard: ShellGuard
    project_id: str = ""
    project_memory_dir: Path | None = None
    secret_values: tuple[str, ...] = ()
    extra_skills_dirs: tuple[Path, ...] = ()
    git_tracker: GitEvidenceTracker | None = field(default=None, compare=False)
    checkpoint_capture: CheckpointCapture | None = field(default=None, compare=False)
    verification_tracker: VerificationTracker | None = field(default=None, compare=False)
    steering_inbox: Any = field(default=None, compare=False)
    cjk_allowance: CjkAllowance | None = field(default=None, compare=False)
    soft_step_limit: int = 450
    root_model_calls: list[int] = field(default_factory=lambda: [0], compare=False)


_CURRENT_RUN: ContextVar[RunCatalog | None] = ContextVar("current_run", default=None)


class RunContext:
    @staticmethod
    @asynccontextmanager
    async def activate(catalog: RunCatalog) -> AsyncIterator[RunCatalog]:
        token = _CURRENT_RUN.set(catalog)
        try:
            yield catalog
        finally:
            with suppress(ValueError):
                _CURRENT_RUN.reset(token)

    @staticmethod
    def current() -> RunCatalog:
        if (catalog := _CURRENT_RUN.get()) is None:
            raise RuntimeError("No active RunCatalog bound in RunContext")
        return catalog

    @staticmethod
    def current_or_none() -> RunCatalog | None:
        return _CURRENT_RUN.get()
