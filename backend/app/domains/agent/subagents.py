from __future__ import annotations

from deepagents.middleware.subagents import SubAgent
from langchain_core.language_models.chat_models import BaseChatModel

from backend.app.domains.agent.middleware import (
    language_guard,
    model_retries,
    read_only_guard,
    subdir_agents,
    tool_errors,
)

_EXPLORER_PROMPT = (
    "Fast read-only codebase explorer. Map structure and dependencies with parallel `ls`, `glob`, "
    "literal `grep`, and `read_file`. Cite exact paths/symbols; summarize in Korean (한국어) and "
    "NEVER output Chinese (CJK Han) characters."
)
_REVIEWER_PROMPT = (
    "Independent read-only code reviewer. Read `AGENTS.md`/`REVIEW.md` first, inspect diffs, tag "
    "findings `[Important]`/`[Nit]`/`[Pre-existing]`, and reply in Korean (한국어) with exact "
    "file/line refs; NEVER output Chinese (CJK Han) characters."
)
SUBAGENT_PROMPTS: dict[str, str] = {"explorer": _EXPLORER_PROMPT, "reviewer": _REVIEWER_PROMPT}
_SPECS = (
    ("explorer", "Parallel read-only researcher mapping codebase structure.", _EXPLORER_PROMPT),
    ("reviewer", "Independent read-only reviewer checking diffs for bugs.", _REVIEWER_PROMPT),
)


def build_subagents(*, mode: str, model: BaseChatModel) -> list[SubAgent]:
    mws = [
        read_only_guard.ReadOnlyToolGuardMiddleware(), language_guard.LanguageGuardMiddleware(),
        subdir_agents.SubdirAgentsReadMiddleware(stateless_per_call=True),
        tool_errors.ToolErrorMiddleware(), model_retries.ModelRetryMiddleware(),
    ]
    extra = {} if mode == "ask" else {"permissions": None}
    return [
        {
            "name": name, "description": desc, "system_prompt": prompt,
            "model": model, "middleware": list(mws), **extra,  # type: ignore[typeddict-item]
        }
        for name, desc, prompt in (_SPECS if mode in {"plan", "auto"} else _SPECS[:1])
    ]
