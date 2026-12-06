"""Assemble and preview effective system prompts, AGENTS.md, and subagent instructions."""

from __future__ import annotations

import asyncio
from contextlib import suppress
from pathlib import Path

from pydantic import BaseModel, Field

from backend.app.domains.agent.middleware import run_prompt as rp
from backend.app.domains.agent.sandbox.repo_map import build_compact_repo_map
from backend.app.domains.agent.sandbox.shell_guard import ShellGuard
from backend.app.domains.agent.subagents import SUBAGENT_PROMPTS
from backend.app.shared import fs
from backend.app.shared.errors import InvalidWorkspaceError, PathEscapeError

_MAX_PREVIEW_BYTES = 200_000


class PromptPreviewResponse(BaseModel):
    workspace_path: str
    mode: str
    base_guidance: str
    mode_prompt: str
    assembled_system_prompt: str
    repo_agents_md: str = ""
    memory_template: str
    subagent_prompts: dict[str, str] = Field(default_factory=dict)


def _read_agents_md(root: Path) -> str:
    with suppress(PathEscapeError, OSError):
        target = fs.resolve_confined(root, "AGENTS.md", reject_root=True)
        if target.is_file():
            with target.open("rb") as fh:
                raw = fh.read(_MAX_PREVIEW_BYTES)
            if b"\x00" not in raw:
                return ShellGuard().scrub_output(raw.decode("utf-8", errors="replace"))
    return ""


class PromptInspector:
    """Inspect assembled agent system prompts and repository AGENTS.md guidance."""

    async def inspect_prompt_preview(
        self, workspace_path: str, *, mode: str = "ask"
    ) -> PromptPreviewResponse:
        if not (root := Path(workspace_path).expanduser().resolve()).is_dir():
            raise InvalidWorkspaceError(workspace_path)
        norm_mode = m if (m := (mode or "ask").strip().lower()) in rp.MODE_PROMPTS else "ask"
        subs = (
            {"explorer": SUBAGENT_PROMPTS["explorer"]}
            if norm_mode == "ask" else dict(SUBAGENT_PROMPTS)
        )
        repo_map, repo_agents = await asyncio.gather(
            asyncio.to_thread(build_compact_repo_map, root),
            asyncio.to_thread(_read_agents_md, root),
        )
        return PromptPreviewResponse(
            workspace_path=str(root),
            mode=norm_mode,
            base_guidance=rp.BASE_AGENT_GUIDANCE,
            mode_prompt=rp.MODE_PROMPTS[norm_mode],
            assembled_system_prompt=rp.build_assembled_system_prompt(
                norm_mode, str(root), repo_map=repo_map
            ),
            repo_agents_md=repo_agents,
            memory_template=rp.PROJECT_MEMORY_SYSTEM_PROMPT,
            subagent_prompts=subs,
        )
