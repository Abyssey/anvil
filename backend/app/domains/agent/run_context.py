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

from backend.app.domains.agent.sandbox.shell_guard import ShellGuard

if TYPE_CHECKING:
    from backend.app.domains.agent.middleware.loop_guard import LoopTracker
    from backend.app.domains.agent.middleware.ui_quality import UiQualityTracker
    from backend.app.domains.agent.middleware.verification import VerificationTracker
    from backend.app.domains.agent.sandbox.checkpoints import CheckpointCapture
    from backend.app.domains.agent.sandbox.cjk_guard import CjkAllowance
    from backend.app.domains.agent.sandbox.file_read_state import FileReadTracker
    from backend.app.domains.agent.sandbox.git_evidence import GitEvidenceTracker
    from backend.app.domains.agent.sandbox.ui_quality import SystomicRunner
    from backend.app.domains.agent.sandbox.workspace_lease import WorkspaceLeaseRegistry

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
    disabled_skills: frozenset[str] = frozenset()
    mcp_read_only_tools: frozenset[str] = frozenset()
    git_tracker: GitEvidenceTracker | None = field(default=None, compare=False)
    checkpoint_capture: CheckpointCapture | None = field(default=None, compare=False)
    verification_tracker: VerificationTracker | None = field(default=None, compare=False)
    ui_quality_tracker: UiQualityTracker | None = field(default=None, compare=False)
    ui_quality_runner: SystomicRunner | None = field(default=None, compare=False)
    steering_inbox: Any = field(default=None, compare=False)
    cjk_allowance: CjkAllowance | None = field(default=None, compare=False)
    loop_tracker: LoopTracker | None = field(default=None, compare=False)
    read_tracker: FileReadTracker | None = field(default=None, compare=False)
    lease_registry: WorkspaceLeaseRegistry | None = field(default=None, compare=False)
    lease_wait_s: float = 30.0
    notices: list[dict[str, object]] = field(default_factory=list, compare=False)
    soft_step_limit: int = 300
    root_model_calls: list[int] = field(default_factory=lambda: [0], compare=False)
    session_auto_approved: list[bool] = field(default_factory=lambda: [False], compare=False)
    backend_cache: dict[tuple[bool, bool], Any] = field(default_factory=dict, compare=False)
    mcp_tool_map: dict[str, Any] = field(default_factory=dict, compare=False)

    @property
    def effective_mode(self) -> str:
        """Return `'auto'` once an interactive `'approve'` run is promoted for the session."""
        if self.mode == "approve" and self.session_auto_approved[0]:
            return "auto"
        return self.mode


def is_tool_error(result: object) -> bool:
    return isinstance(result, ToolMessage) and getattr(result, "status", None) == "error"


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
