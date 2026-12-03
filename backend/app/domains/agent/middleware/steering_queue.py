"""Middleware injecting mid-run user steering prompts before model calls."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from langchain.agents.middleware import AgentMiddleware
from langchain.agents.middleware.types import AgentState
from langchain_core.messages import HumanMessage
from langgraph.runtime import Runtime

from backend.app.domains.agent import run_context as rc


@dataclass(frozen=True)
class SteerItem:
    id: str
    raw_content: str
    pinned_skills: tuple[str, ...] = ()

    @property
    def formatted_content(self) -> str:
        if not self.pinned_skills:
            return self.raw_content
        refs = ", ".join(f"`/skills/{s}/SKILL.md`" for s in self.pinned_skills)
        return f"[Pinned skills: {refs}]\n\n{self.raw_content}"

    def to_entry(self) -> dict[str, Any]:
        return {
            "id": self.id, "content": self.raw_content, "pinned_skills": list(self.pinned_skills)
        }


def drain_steers(inbox: list[SteerItem] | None) -> list[SteerItem]:
    """Drain queued steering items atomically in FIFO order."""
    out = list(inbox or ())
    if inbox:
        inbox.clear()
    return out


class SteeringQueueMiddleware(AgentMiddleware):
    """Inject queued user steering messages and pinned skills prior to LLM call."""

    async def abefore_model(
        self, state: AgentState[Any], runtime: Runtime[Any]
    ) -> dict[str, Any] | None:
        cat = rc.RunContext.current_or_none()
        if cat is None or not (drained := drain_steers(cat.steering_inbox)):
            return None
        pins = list(dict.fromkeys([
            *(state.get("pinned_skills") or []), *(p for i in drained for p in i.pinned_skills)
        ]))
        msgs = [
            HumanMessage(content=i.formatted_content, additional_kwargs={"lc_steer": i.to_entry()})
            for i in drained
        ]
        return {"messages": msgs, **({"pinned_skills": pins} if pins else {})}
