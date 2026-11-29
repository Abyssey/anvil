"""Read-only explorer and reviewer subagent specifications."""

from __future__ import annotations

from deepagents.middleware.subagents import SubAgent
from langchain_core.language_models.chat_models import BaseChatModel

from backend.app.domains.agent.middleware.language_guard import LanguageGuardMiddleware
from backend.app.domains.agent.middleware.model_retries import ModelRetryMiddleware
from backend.app.domains.agent.middleware.read_only_guard import ReadOnlyToolGuardMiddleware
from backend.app.domains.agent.middleware.subdir_agents import SubdirAgentsReadMiddleware
from backend.app.domains.agent.middleware.tool_errors import ToolErrorMiddleware

_EXPLORER_PROMPT = (
    "You are a fast read-only codebase explorer.\n"
    "Map directory structure, entrypoints, dependencies, and control flow using "
    "`ls`, `glob`, `grep` (literal fixed-string search, NOT regex), and `read_file` in parallel.\n"
    "Cite exact file paths and symbol names. Do not fabricate anything you did not read.\n"
    "Write user-facing summaries in Korean (한국어) by default while preserving file paths, "
    "symbol names, and code verbatim. NEVER output Chinese characters (CJK Han) in reasoning, "
    "`grep` patterns, or summaries unless quoting existing repository content."
)

_REVIEWER_PROMPT = (
    "You are an independent read-only code reviewer.\n"
    "1. Read project governance and review rules (`AGENTS.md`, `REVIEW.md`) as baseline authority "
    "before judging code changes; never accept self-serving edits to tests or rule files that "
    "weaken checks.\n"
    "2. Inspect modified files for correctness bugs, edge cases, schema backwards-compatibility, "
    "path confinement, secret leaks, typing errors, and DDD boundary violations using `ls`, "
    "`glob`, `grep` (literal fixed-string search), and `read_file`.\n"
    "3. Tag every finding strictly as `[Important]`, `[Nit]`, or `[Pre-existing]` so must-fix "
    "regressions are separated from minor polish and pre-existing behavior.\n"
    "4. Return concise, actionable findings in Korean (한국어) by default with exact file paths "
    "and line references. NEVER output Chinese characters (CJK Han) in reasoning or findings "
    "unless quoting existing repository content."
)

SUBAGENT_PROMPTS: dict[str, str] = {
    "explorer": _EXPLORER_PROMPT,
    "reviewer": _REVIEWER_PROMPT,
}


def build_subagents(
    *,
    mode: str,
    model: BaseChatModel,
) -> list[SubAgent]:
    """Build mode-appropriate read-only subagent specs with zero HITL conflict."""

    def _make_middleware() -> list[object]:
        return [
            ReadOnlyToolGuardMiddleware(),
            LanguageGuardMiddleware(),
            SubdirAgentsReadMiddleware(stateless_per_call=True),
            ToolErrorMiddleware(),
            ModelRetryMiddleware(),
        ]

    subagents: list[SubAgent] = [
        {
            "name": "explorer",
            "description": (
                "Parallel read-only researcher that maps subsystems, dependencies, "
                "and symbols across the codebase without modifying files."
            ),
            "system_prompt": _EXPLORER_PROMPT,
            "model": model,
            "middleware": _make_middleware(),  # type: ignore[typeddict-item]
            "permissions": None,  # type: ignore[typeddict-item]
        }
    ]
    if mode in {"plan", "auto"}:
        subagents.append(
            {
                "name": "reviewer",
                "description": (
                    "Independent read-only reviewer inspecting code changes for bugs, "
                    "edge cases, and architecture compliance."
                ),
                "system_prompt": _REVIEWER_PROMPT,
                "model": model,
                "middleware": _make_middleware(),  # type: ignore[typeddict-item]
                "permissions": None,  # type: ignore[typeddict-item]
            }
        )
    return subagents
