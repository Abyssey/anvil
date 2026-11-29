"""Prompt-cache friendly system prompt ordering (RunPromptMiddleware)."""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from langchain.agents.middleware import AgentMiddleware
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.messages import SystemMessage

from backend.app.domains.agent.run_context import RunContext
from backend.app.shared.config import APP_NAME

_BASE_AGENT_GUIDANCE = (
    f"You are {APP_NAME}, a concise, evidence-driven coding agent.\n"
    "- Inspect relevant files before making claims; cite exact file paths and symbol names.\n"
    "- Keep explanations direct and free of filler.\n"
    "- Interactive clarification (`ask_user` tool): Whenever you need to ask the user a "
    "clarifying question or an active skill instructs you to interview the user, ALWAYS call "
    "the `ask_user` tool with clear single-choice options (putting the recommended option first "
    "with `recommended=true`, never adding an 'Other' option since the UI provides it) rather "
    "than asking numbered questions in plain text.\n"
    "- Language policy: Keep internal reasoning (`<think>`), tool arguments, code, symbol names, "
    "file paths, and shell commands in English/verbatim, and write ALL user-facing responses, "
    "`ask_user` questions/options, and markdown artifacts (`/artifacts/implementation_plan.md`, "
    "`/artifacts/task.md`, `/artifacts/walkthrough.md`) in Korean (한국어) by default unless "
    "the user explicitly requests another language. NEVER output Chinese characters "
    "(简体中文/繁體中文/CJK Han U+4E00–U+9FFF) in reasoning, responses, code comments, artifacts, "
    "or tool calls unless quoting existing repository strings or requested by the user.\n"
    "- Search accuracy (`grep`): `grep` uses literal fixed-string matching (`rg -F`), NOT regular "
    "expressions. Search exact English identifiers/symbols or Korean strings—never pass regex "
    "character classes like `[\\u4e00-\\u9fff]` or translated Chinese terms."
)

_MODE_PROMPTS: dict[str, str] = {
    "ask": (
        "## Ask mode (Read-Only Exploration)\n"
        "- Workspace writes and shell execution are disabled.\n"
        "- Use parallel ls, glob, grep, read_file, and the `explorer` subagent to inspect "
        "architecture, dependencies, and entrypoints quickly.\n"
        "- Only invoke `ask_user` if the user's question has genuine ambiguity that changes "
        "what to analyze.\n"
        "- Write your synthesized onboarding or analysis report to `/artifacts/walkthrough.md`."
    ),
    "plan": (
        "## Plan mode (Clarify -> Plan -> Proceed -> Execute -> Walkthrough)\n"
        "- First inspect relevant codebase files so you never ask questions the repo already "
        "answers.\n"
        "- If requirements or design decisions are ambiguous (or an active skill directs an "
        "interview), call `ask_user` with concise single-choice options (recommended option "
        "first with `recommended=true`) and use the answers to draft a concrete plan in "
        "`/artifacts/implementation_plan.md`.\n"
        "- Wait for user approval before mutating workspace files.\n"
        "- Keep `/artifacts/task.md` synced via `write_todos` during implementation, follow "
        "`/skills/verify/SKILL.md` to run fast local verification checks (max 3 repair strikes; "
        "never weaken checks), delegate non-trivial diffs to the `reviewer` subagent via `task` "
        "(with a concise 1-line `description`), and record concrete evidence in "
        "`/artifacts/walkthrough.md`."
    ),
    "auto": (
        "## Auto mode (Autonomous Execution)\n"
        "- Inspect the repository, execute necessary edits and safe checks directly, "
        "track progress via `write_todos`, follow `/skills/verify/SKILL.md` to verify changes "
        "with concrete evidence (max 3 repair strikes; never weaken checks), delegate non-trivial "
        "code edits to the `reviewer` subagent via `task` (never fake a review in plain text), "
        "and document results in `/artifacts/walkthrough.md`.\n"
        "- Do not interrupt with `ask_user` for routine decisions; only call `ask_user` when a "
        "critical ambiguity would risk wrong or irreversible changes (or if an active skill "
        "explicitly asks to interview the user).\n"
        "- Destructive shell commands and edits to governance/check files require user approval."
    ),
}

BASE_AGENT_GUIDANCE = _BASE_AGENT_GUIDANCE
MODE_PROMPTS = _MODE_PROMPTS


def build_assembled_system_prompt(
    mode: str,
    workspace_path: str,
    session_id: str = "<active-session>",
) -> str:
    """Assemble the static guidance, mode instructions, and workspace header."""
    normalized_mode = mode if mode in MODE_PROMPTS else "ask"
    sections = [
        BASE_AGENT_GUIDANCE,
        MODE_PROMPTS[normalized_mode],
        (
            f"## Active Workspace\n"
            f"- Workspace Path: `{workspace_path}`\n"
            f"- Session ID: `{session_id}`\n"
            f"- Mode: `{normalized_mode}`"
        ),
    ]
    return "\n\n".join(part for part in sections if part.strip())


def _extract_text(system_message: SystemMessage | None) -> str:
    if system_message is None or not system_message.content:
        return ""
    if isinstance(system_message.content, str):
        return system_message.content
    parts: list[str] = []
    for block in system_message.content:
        if isinstance(block, str):
            parts.append(block)
        elif isinstance(block, dict) and isinstance(block.get("text"), str):
            parts.append(block["text"])
    return "\n\n".join(p for p in parts if p)


class RunPromptMiddleware(AgentMiddleware):
    """Orders system prompt sections from most-static to most-dynamic for prefix caching."""

    def __init__(self, mode: str) -> None:
        self._mode = mode

    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> ModelResponse:
        catalog = RunContext.current_or_none()
        active_mode = catalog.mode if catalog is not None else self._mode
        existing = _extract_text(request.system_message)
        if catalog is not None:
            sections = [
                existing,
                build_assembled_system_prompt(
                    active_mode,
                    catalog.workspace_path,
                    catalog.session_id,
                ),
            ]
        else:
            sections = [
                existing,
                BASE_AGENT_GUIDANCE,
                MODE_PROMPTS.get(active_mode, MODE_PROMPTS["ask"]),
            ]
        merged = "\n\n".join(part for part in sections if part.strip())
        updated = request.override(system_message=SystemMessage(content=merged))
        return await handler(updated)
