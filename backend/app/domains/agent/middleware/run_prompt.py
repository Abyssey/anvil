from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Sequence
from pathlib import Path
from typing import Any

from deepagents.backends.protocol import FileDownloadResponse
from deepagents.middleware.memory import MemoryMiddleware, MemoryState, MemoryStateUpdate
from langchain.agents.middleware import AgentMiddleware
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.messages import SystemMessage
from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool
from langgraph.runtime import Runtime

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.run_context import RunContext
from backend.app.domains.agent.sandbox.repo_map import build_compact_repo_map
from backend.app.shared.config import APP_NAME

logger = logging.getLogger(__name__)
PROJECT_MEMORY_SOURCES: tuple[str, ...] = ("/AGENTS.md", "/memories/project/AGENTS.md")
PROJECT_MEMORY_SYSTEM_PROMPT = (
    "<agent_memory>\n{agent_memory}\n</agent_memory>\n\n<memory_guidelines>\n"
    "- Session scope: conversation and `/artifacts/` belong only to the active session.\n"
    "- Project scope: `/AGENTS.md` and `/memories/project/AGENTS.md` (<=200 lines / 8 KB; "
    "update only in approved `plan` or `auto` mode, never secrets).\n</memory_guidelines>"
)
BASE_AGENT_GUIDANCE = (
    f"You are {APP_NAME}, a concise, evidence-driven coding agent.\n"
    "- Virtual root `/` maps directly to the Active Workspace Path. Save ALL user-requested "
    "files, scripts, notes, and project docs inside `/` (never under `/artifacts/`).\n"
    "- `/artifacts/` is strictly an app-internal session store reserved ONLY for "
    "`/artifacts/implementation_plan.md`, `/artifacts/task.md`, and `/artifacts/walkthrough.md`.\n"
    "- Inspect relevant files first; cite exact paths under the Active Workspace Path and symbol "
    "names in replies; use `ask_user` (`recommended=true` first, no 'Other' option); `grep` uses "
    "literal matching (`rg -F`), NOT regexes.\n"
    "- Keep `<think>`, code, paths, and commands in English/verbatim; write ALL user-facing "
    "replies and `/artifacts/` docs in Korean (한국어) by default. NEVER output Chinese characters "
    "(CJK Han) unless quoting repository content or requested."
)
MODE_PROMPTS: dict[str, str] = {
    "ask": (
        "## Ask mode (Strictly Read-Only Q&A & Exploration)\n"
        "- File writes, edits, deletions, todo updates, and shell execution are strictly disabled "
        "(`write_file`, `edit_file`, `delete`, `execute`, `write_todos` unavailable).\n"
        "- Inspect via `ls`, `glob`, `grep`, `read_file`, and `explorer` (`task` with "
        "`subagent_type='explorer'`), then answer directly in chat in Korean (한국어). "
        "If code changes or commands are requested, show proposed snippets in chat and advise "
        "switching to `Approve` or `Auto` mode."
    ),
    "approve": (
        "## Approve mode (Default Interactive Permission Mode — Read Freely, Ask Before Changes)\n"
        "- For questions, explanations, or codebase exploration, inspect with `ls`, `glob`, "
        "`grep`, `read_file`, and `explorer` without editing files, and reply in Korean.\n"
        "- For implementation, bugfix, refactoring, or verification tasks, track `write_todos`, "
        "edit workspace files under `/`, and run checks; workspace edits and mutating/test shell "
        "commands automatically pause for user approval unless promoted for the session."
    ),
    "plan": (
        "## Plan mode (Phase 1: Clarify & Plan -> User Proceed -> Phase 2: Execute & Verify)\n"
        "- Before plan approval: workspace/memory edits, deletions, todos, and shell execution are "
        "locked; inspect via read-only tools/`explorer`, clarify via `ask_user`, and write ONLY "
        "`/artifacts/implementation_plan.md`.\n"
        "- After user clicks Proceed: track `write_todos`, edit workspace files under `/`, verify "
        "per `/skills/verify/SKILL.md` (max 3 strikes), run `reviewer`, and update "
        "`/artifacts/walkthrough.md` (on follow-up turns, read `/artifacts/walkthrough.md` first "
        "and append a new turn section rather than erasing prior turn summaries)."
    ),
    "auto": (
        "## Auto mode (Autonomous Execution)\n"
        "- Inspect, track `write_todos`, edit workspace files under `/`, verify per "
        "`/skills/verify/SKILL.md` (max 3 strikes), run `reviewer`, and update "
        "`/artifacts/walkthrough.md` (on follow-up turns, read `/artifacts/walkthrough.md` first "
        "and append a new turn section rather than erasing prior turn summaries) without upfront "
        "plan-review pause (destructive commands and governance files still require user approval)."
    ),
}


def build_assembled_system_prompt(
    mode: str, workspace_path: str | Path, session_id: str = "<active-session>",
    *, repo_map: str = "",
) -> str:
    norm = mode if mode in MODE_PROMPTS else "ask"
    hdr = (
        f"## Active Workspace\n"
        f"- Workspace Path: `{workspace_path}` (virtual root `/` — save ALL project files here)\n"
        f"- Internal Session Artifacts: `/artifacts/` (strictly `implementation_plan.md`, "
        f"`task.md`, `walkthrough.md` ONLY)\n"
        f"- Session ID: `{session_id}`\n- Mode: `{norm}`"
    )
    parts = [BASE_AGENT_GUIDANCE, MODE_PROMPTS[norm], hdr]
    if repo_map.strip():
        parts.append(repo_map.strip())
    return "\n\n".join(parts)

def _sys_text(msg: SystemMessage | None) -> str:
    if msg is None or not msg.content:
        return ""
    if isinstance(msg.content, str):
        return msg.content
    return "\n\n".join(
        b if isinstance(b, str) else b["text"] for b in msg.content
        if isinstance(b, str)
        or (isinstance(b, dict) and isinstance(b.get("text"), str) and b["text"])
    )


def _scope_task_tool(
    tool: BaseTool | dict[str, Any], *, allow_reviewer: bool
) -> BaseTool | dict[str, Any]:
    if not isinstance(tool, BaseTool) or tool.name != "task" or not tool.description:
        return tool
    drop = (
        "- general-purpose:",
        "- When only general-purpose is available",
        *(() if allow_reviewer else ("- reviewer:",)),
    )
    lines = [ln for ln in tool.description.splitlines() if not ln.lstrip().startswith(drop)]
    cleaned = "\n".join(lines)
    return tool.model_copy(update={"description": cleaned}) if cleaned != tool.description else tool


def _filter_mode_tools(
    tools: Sequence[BaseTool | dict[str, Any]] | None, *, mode: str, plan_approved: bool
) -> list[BaseTool | dict[str, Any]] | None:
    if tools is None:
        return None
    blocked = (
        rc.ASK_BLOCKED_TOOLS
        if mode == "ask"
        else (rc.PLAN_PREAPPROVAL_BLOCKED_TOOLS if mode == "plan" and not plan_approved else set())
    )
    allow_rev = mode in {"approve", "auto"} or (mode == "plan" and plan_approved)
    return [
        _scope_task_tool(t, allow_reviewer=allow_rev)
        for t in tools
        if rc.tool_name(t) not in blocked
    ]


class RunPromptMiddleware(AgentMiddleware):
    def __init__(self, mode: str) -> None:
        self._mode = mode

    async def awrap_model_call(
        self, request: ModelRequest, handler: Callable[[ModelRequest], Awaitable[ModelResponse]]
    ) -> ModelResponse:
        cat = RunContext.current_or_none()
        mode = cat.mode if cat is not None else self._mode
        approved = bool((request.state or {}).get("plan_approved"))
        repo_map = (
            await asyncio.to_thread(build_compact_repo_map, cat.workspace_path)
            if cat is not None
            else ""
        )
        tail = (
            [
                build_assembled_system_prompt(
                    mode, cat.workspace_path, cat.session_id, repo_map=repo_map
                )
            ]
            if cat is not None
            else [BASE_AGENT_GUIDANCE, MODE_PROMPTS.get(mode, MODE_PROMPTS["ask"])]
        )
        over_budget = False
        if cat is not None:
            cat.root_model_calls[0] += 1
            over_budget = cat.root_model_calls[0] >= cat.soft_step_limit
        if over_budget:
            tail.append(
                "## Step Budget Reached\n- Per-turn tool step budget reached. Do NOT call any "
                "further tools; summarize completed work, findings, and remaining next steps "
                "clearly in Korean (한국어)."
            )
        merged = "\n\n".join(p for p in [_sys_text(request.system_message), *tail] if p.strip())
        overrides: dict[str, Any] = {"system_message": SystemMessage(content=merged)}
        filtered = _filter_mode_tools(request.tools, mode=mode, plan_approved=approved)
        if over_budget:
            overrides["tools"] = []
        elif filtered is not None:
            overrides["tools"] = filtered
        return await handler(request.override(**overrides))


def _decode(sources: Sequence[str], res: Sequence[FileDownloadResponse]) -> MemoryStateUpdate:
    out: dict[str, str] = {}
    for p, r in zip(sources, res, strict=True):
        if r.error is not None and r.error != "file_not_found":
            logger.warning("Skipping memory source %s: %s", p, r.error)
        elif r.error is None and r.content is not None:
            out[p] = r.content.decode("utf-8", errors="replace")
    return MemoryStateUpdate(memory_contents=out)


class DynamicMemoryMiddleware(MemoryMiddleware[Any, Any]):
    @property
    def name(self) -> str:
        return "MemoryMiddleware"
    def before_agent(
        self, state: MemoryState, runtime: Runtime[Any], config: RunnableConfig
    ) -> MemoryStateUpdate | None:
        return _decode(self.sources, self._backend.download_files(list(self.sources)))
    async def abefore_agent(
        self, state: MemoryState, runtime: Runtime[Any], config: RunnableConfig
    ) -> MemoryStateUpdate | None:
        return _decode(self.sources, await self._backend.adownload_files(list(self.sources)))
