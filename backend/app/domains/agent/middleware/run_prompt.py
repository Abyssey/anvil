from __future__ import annotations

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
from langgraph.runtime import Runtime

from backend.app.domains.agent.run_context import RunContext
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
    "- Inspect relevant files first; cite exact paths/symbols; use `ask_user` (`recommended=true` "
    "first, no 'Other' option); `grep` uses literal matching (`rg -F`), NOT regexes.\n"
    "- Keep `<think>`, code, paths, and commands in English/verbatim; write ALL user-facing "
    "replies and `/artifacts/` docs in Korean (한국어) by default. NEVER output Chinese characters "
    "(CJK Han) unless quoting repository content or requested."
)
MODE_PROMPTS: dict[str, str] = {
    "ask": (
        "## Ask mode (Read-Only Exploration)\n- Writes/shell disabled; inspect via `ls`, `glob`, "
        "`grep`, `read_file`, and `explorer`, then write `/artifacts/walkthrough.md`."
    ),
    "plan": (
        "## Plan mode (Clarify -> Plan -> Proceed -> Execute -> Walkthrough)\n- Clarify via "
        "`ask_user`, write `/artifacts/implementation_plan.md`, wait for approval, track "
        "`write_todos`, verify per `/skills/verify/SKILL.md` (max 3 strikes), run `reviewer`, "
        "and write `/artifacts/walkthrough.md`."
    ),
    "auto": (
        "## Auto mode (Autonomous Execution)\n- Inspect, edit, track `write_todos`, verify per "
        "`/skills/verify/SKILL.md` (max 3 strikes), run `reviewer`, and write "
        "`/artifacts/walkthrough.md` (destructive commands/governance files require approval)."
    ),
}


def build_assembled_system_prompt(
    mode: str, workspace_path: str | Path, session_id: str = "<active-session>"
) -> str:
    norm = mode if mode in MODE_PROMPTS else "ask"
    hdr = (
        f"## Active Workspace\n- Workspace Path: `{workspace_path}`\n"
        f"- Session ID: `{session_id}`\n- Mode: `{norm}`"
    )
    return "\n\n".join((BASE_AGENT_GUIDANCE, MODE_PROMPTS[norm], hdr))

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


class RunPromptMiddleware(AgentMiddleware):
    def __init__(self, mode: str) -> None:
        self._mode = mode

    async def awrap_model_call(
        self, request: ModelRequest, handler: Callable[[ModelRequest], Awaitable[ModelResponse]]
    ) -> ModelResponse:
        cat = RunContext.current_or_none()
        mode = cat.mode if cat is not None else self._mode
        tail = (
            [build_assembled_system_prompt(mode, cat.workspace_path, cat.session_id)]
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
        if over_budget:
            overrides["tools"] = []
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
