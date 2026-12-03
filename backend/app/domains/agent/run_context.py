"""Per-run execution catalog and async contextvar binding."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from contextvars import ContextVar
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

from langchain_core.messages import ToolMessage
from langgraph.prebuilt.tool_node import ToolCallRequest

from backend.app.domains.agent.shell_guard import ShellGuard

if TYPE_CHECKING:
    from backend.app.domains.agent.checkpoints import CheckpointCapture
    from backend.app.domains.agent.cjk_guard import CjkAllowance
    from backend.app.domains.agent.middleware.git_evidence import GitEvidenceTracker
    from backend.app.domains.agent.middleware.verification import VerificationTracker

WS_MUTATING_TOOLS = frozenset({"write_file", "edit_file", "delete"})
ALL_MUTATING_TOOLS = WS_MUTATING_TOOLS | {"execute"}
ASK_BLOCKED_TOOLS = ALL_MUTATING_TOOLS | {"write_todos"}
PLAN_PREAPPROVAL_BLOCKED_TOOLS = frozenset({"delete", "execute", "write_todos"})
CP_IGNORED = frozenset({
    ".git", "node_modules", ".venv", "__pycache__", "dist",
    ".data", ".pytest_cache", ".mypy_cache", ".ruff_cache",
})


def tool_name(t: object) -> str:
    """Extract canonical tool name from a LangChain BaseTool or OpenAI dict."""
    if not isinstance(t, dict):
        return str(getattr(t, "name", ""))
    fn = t.get("function")
    return (
        fn["name"]
        if isinstance(fn, dict) and isinstance(fn.get("name"), str)
        else str(t.get("name") or "")
    )


def tool_err(request: ToolCallRequest, content: str) -> ToolMessage:
    """Construct a structured ToolMessage with error status from a tool request."""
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
    """Async ContextVar manager isolating concurrent agent runs per session."""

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
