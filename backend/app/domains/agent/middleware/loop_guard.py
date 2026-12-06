"""Behavioral loop & stuck-state circuit breaker for root agent and subagents."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from langchain.agents.middleware import AgentMiddleware
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.messages import AIMessage, BaseMessage, SystemMessage, ToolMessage
from langgraph.errors import GraphBubbleUp, NodeCancelledError
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.types import Command

from backend.app.domains.agent import run_context as rc

_GUARDED_TOOLS = frozenset({"ls", "glob", "grep", "read_file", "execute"})
_OBS_EMPTY_HINTS = ("no matches", "no files", "0 matches", "not found")
_WRAP_UP_SYSTEM_NOTE = (
    "\n\n## Loop Guard Engaged\n"
    "- 동일한 도구·인자 반복 또는 진전 없는 탐색 루프가 감지되어 추가 도구 호출을 중단합니다.\n"
    "- 지금까지 확인한 파일·근거와 남은 과제를 한국어(한국어)로 명확히 요약해 응답하세요."
)


def _canonical_signature(tool_name: str, args: object) -> str:
    if isinstance(args, Mapping):
        try:
            payload = json.dumps(dict(args), sort_keys=True, ensure_ascii=False, default=str)
        except TypeError:
            payload = str(args)
    else:
        payload = str(args or "")
    return f"{tool_name}:{payload}"


def _is_unproductive_result(tool_name: str, res: ToolMessage) -> bool:
    if getattr(res, "status", None) == "error":
        return True
    if tool_name not in {"glob", "grep", "ls", "read_file"}:
        return False
    text = (res.content if isinstance(res.content, str) else str(res.content or "")).strip()
    if not text:
        return True
    low = text.lower()
    return len(low) < 160 and any(h in low for h in _OBS_EMPTY_HINTS)


def _is_ping_pong(recent: Sequence[str], pair_count: int) -> bool:
    need = pair_count * 2
    if len(recent) < need:
        return False
    tail = recent[-need:]
    a, b = tail[0], tail[1]
    return a != b and all(tail[i] == (a if i % 2 == 0 else b) for i in range(need))


@dataclass
class LoopTracker:
    """Per-run root-agent tool call tracker detecting repetition and ping-pong loops."""

    repeat_warn_at: int = 3
    repeat_stop_at: int = 5
    empty_warn_at: int = 6
    call_counts: dict[str, int] = field(default_factory=dict)
    recent_signatures: list[str] = field(default_factory=list)
    consecutive_unproductive_reads: int = 0
    force_wrap_up: bool = False

    def reset_on_mutation(self) -> None:
        self.call_counts.clear()
        self.recent_signatures.clear()
        self.consecutive_unproductive_reads = 0

    def record(self, tool_name: str, args: object, *, unproductive: bool) -> str | None:
        sig = _canonical_signature(tool_name, args)
        count = self.call_counts.get(sig, 0) + 1
        self.call_counts[sig] = count
        self.recent_signatures.append(sig)
        if len(self.recent_signatures) > 8:
            del self.recent_signatures[:-8]

        if unproductive:
            self.consecutive_unproductive_reads += 1
        else:
            self.consecutive_unproductive_reads = 0

        if count >= self.repeat_stop_at or _is_ping_pong(self.recent_signatures, 3):
            self.force_wrap_up = True
            return (
                "\n\n[Loop Guard] 동일/교차 도구 호출 반복 한도에 도달했습니다. "
                "추가 도구 호출 없이 지금까지 확인한 근거로 답변을 정리하세요."
            )
        if count == self.repeat_warn_at:
            return (
                f"\n\n[Loop Guard] 동일한 `{tool_name}` 호출을 {count}회 반복했습니다. "
                "같은 인자로 재호출하지 말고 `<workspace_layout>` 경로를 참고해 전략을 바꾸세요."
            )
        if _is_ping_pong(self.recent_signatures, 2):
            return (
                "\n\n[Loop Guard] 두 도구 호출이 교차 반복(`A↔B`)되고 있습니다. "
                "이미 수집된 정보로 다음 단계로 진행하세요."
            )
        if self.consecutive_unproductive_reads == self.empty_warn_at:
            return (
                f"\n\n[Loop Guard] 연속 {self.empty_warn_at}회 탐색 결과가 비어 있거나 "
                "실패했습니다. 검색어/경로를 바꾸거나 확인된 범위 내에서 정리하세요."
            )
        return None


def _analyze_subagent_history(messages: Sequence[BaseMessage]) -> tuple[str | None, bool]:
    """Statelessly scan subagent message history so parallel subagents stay isolated."""
    counts: dict[str, int] = {}
    recent: list[str] = []
    warn = False
    for msg in messages:
        if not isinstance(msg, AIMessage) or not msg.tool_calls:
            continue
        for tc in msg.tool_calls:
            name = str(tc.get("name") or "")
            if name not in _GUARDED_TOOLS:
                continue
            sig = _canonical_signature(name, tc.get("args"))
            counts[sig] = counts.get(sig, 0) + 1
            recent.append(sig)
            if len(recent) > 8:
                del recent[:-8]
            if counts[sig] >= 5 or _is_ping_pong(recent, 3):
                return (
                    "\n\n[Loop Guard] 동일한 탐색 호출이 반복되어 도구 호출을 중단합니다. "
                    "지금까지 확보한 근거만 한국어로 간결히 요약하세요.",
                    True,
                )
            if counts[sig] >= 3 or _is_ping_pong(recent, 2):
                warn = True
    if warn:
        return (
            "\n\n[Loop Guard] 이미 실행한 탐색 호출을 반복하지 말고 다른 경로를 조회하거나 "
            "현재까지 확인한 내용으로 요약을 마무리하세요.",
            False,
        )
    return None, False


class LoopGuardMiddleware(AgentMiddleware):
    """Detect unproductive repetitive tool loops without choking deep legitimate tasks."""

    def __init__(self, *, scope: Literal["root", "subagent"] = "root") -> None:
        self._scope = scope

    async def awrap_model_call(
        self, request: ModelRequest, handler: Callable[[ModelRequest], Awaitable[ModelResponse]]
    ) -> ModelResponse:
        note: str | None = None
        strip_tools = False
        if self._scope == "root":
            cat = rc.RunContext.current_or_none()
            if cat is not None and cat.loop_tracker is not None and cat.loop_tracker.force_wrap_up:
                note, strip_tools = _WRAP_UP_SYSTEM_NOTE, True
        else:
            note, strip_tools = _analyze_subagent_history(request.messages)

        if note or strip_tools:
            base = request.system_message.content if request.system_message else ""
            raw_merged = f"{base}{note or ''}" if isinstance(base, str) else (note or "")
            merged = raw_merged.strip()
            overrides: dict[str, Any] = {"system_message": SystemMessage(content=merged)}
            if strip_tools:
                overrides["tools"] = []
            return await handler(request.override(**overrides))
        return await handler(request)

    async def awrap_tool_call(
        self, request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        try:
            res = await handler(request)
        except (GraphBubbleUp, NodeCancelledError, asyncio.CancelledError):
            raise
        if self._scope != "root" or not isinstance(res, ToolMessage):
            return res
        if (cat := rc.RunContext.current_or_none()) is None or cat.loop_tracker is None:
            return res

        tname = str(request.tool_call.get("name") or "")
        if tname in rc.WS_MUTATING_TOOLS and getattr(res, "status", None) != "error":
            cat.loop_tracker.reset_on_mutation()
            return res
        if tname not in _GUARDED_TOOLS:
            return res

        notice = cat.loop_tracker.record(
            tname, request.tool_call.get("args"),
            unproductive=_is_unproductive_result(tname, res),
        )
        if notice:
            txt = res.content if isinstance(res.content, str) else str(res.content or "")
            return res.model_copy(update={"content": f"{txt}{notice}", "name": res.name or tname})
        return res
