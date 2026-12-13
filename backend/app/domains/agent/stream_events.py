"""Pure stream chunk and message payload translators into HarnessEvents."""

from __future__ import annotations

import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from backend.app.domains.agent.sandbox.cjk_guard import CjkAllowance, CjkStreamSanitizer

_MAX_PERSISTED_ARG_CHARS = 16_000


def _truncate_arg_value(val: object, *, depth: int = 0) -> object:
    if isinstance(val, str):
        if len(val) <= _MAX_PERSISTED_ARG_CHARS:
            return val
        omitted = len(val) - _MAX_PERSISTED_ARG_CHARS
        return f"{val[:_MAX_PERSISTED_ARG_CHARS]}\n...[truncated {omitted} chars]"
    if depth >= 4:
        return val
    if isinstance(val, Mapping):
        return {str(k): _truncate_arg_value(v, depth=depth + 1) for k, v in val.items()}
    if isinstance(val, list):
        return [_truncate_arg_value(v, depth=depth + 1) for v in val]
    return val


def truncate_tool_args(args: Mapping[str, Any]) -> dict[str, Any]:
    """Bound oversized string payloads inside streamed/persisted tool arguments."""
    return {str(k): _truncate_arg_value(v) for k, v in args.items()}


@dataclass(frozen=True)
class HarnessEvent:
    event: str
    data: dict[str, Any] = field(default_factory=dict)


def extract_chunk_events(
    chunk: object, sub: str | None, think_s: CjkStreamSanitizer, tok_s: CjkStreamSanitizer
) -> list[HarnessEvent]:
    """Extract sanitized thinking/token events from an AIMessageChunk."""
    if sub is not None:
        return []
    ak = getattr(chunk, "additional_kwargs", None)
    pairs: list[tuple[str, object, CjkStreamSanitizer]] = (
        [("thinking", ak.get("reasoning_content"), think_s)] if isinstance(ak, Mapping) else []
    )
    if getattr(chunk, "type", "") == "AIMessageChunk":
        c = getattr(chunk, "content", None)
        blocks: Sequence[object] = (
            [{"type": "text", "text": c}]
            if isinstance(c, str) else (c if isinstance(c, list) else ())
        )
        for b in blocks:
            if isinstance(b, Mapping):
                bt = str(b.get("type") or "")
                if bt in {"thinking", "reasoning"}:
                    pairs.append(("thinking", b.get("thinking") or b.get("text"), think_s))
                elif bt == "text":
                    pairs.append(("token", b.get("text"), tok_s))
    return [
        HarnessEvent(k, {"text": cl})
        for k, raw, s in pairs if isinstance(raw, str) and raw and (cl := s.sanitize(raw))
    ]


def extract_token_usage(msg: object) -> tuple[int, int]:
    """Read (input_tokens, output_tokens) from LangChain or OpenAI usage metadata."""
    um = getattr(msg, "usage_metadata", None)
    if isinstance(um, Mapping) and (
        isinstance(um.get("input_tokens"), int) or isinstance(um.get("output_tokens"), int)
    ):
        return int(um.get("input_tokens") or 0), int(um.get("output_tokens") or 0)
    rm = getattr(msg, "response_metadata", None)
    tu = (rm.get("token_usage") or rm.get("usage")) if isinstance(rm, Mapping) else None
    if not isinstance(tu, Mapping):
        return 0, 0
    return (
        int(tu.get("prompt_tokens") or tu.get("input_tokens") or 0),
        int(tu.get("completion_tokens") or tu.get("output_tokens") or 0),
    )


def extract_thinking(msg: object, alw: CjkAllowance | None) -> str:
    """Extract and sanitize per-step reasoning text up to 4,000 chars."""
    ak, c = getattr(msg, "additional_kwargs", None), getattr(msg, "content", None)
    parts: list[str] = []
    if isinstance(ak, Mapping) and isinstance(rt := ak.get("reasoning_content"), str) and rt:
        parts.append(rt)
    if isinstance(c, list):
        for b in c:
            if (
                isinstance(b, Mapping)
                and b.get("type") in {"thinking", "reasoning"}
                and isinstance(bt := (b.get("thinking") or b.get("text")), str)
                and bt
            ):
                parts.append(bt)
    raw = "\n".join(parts).strip()
    return (alw.strip_unallowed_cjk(raw).strip() if alw else raw)[:4000] if raw else ""


def has_thinking(msg: object) -> bool:
    """Return True if *msg* carries reasoning_content or thinking content blocks."""
    ak, c = getattr(msg, "additional_kwargs", None), getattr(msg, "content", None)
    if isinstance(ak, Mapping) and ak.get("reasoning_content"):
        return True
    return isinstance(c, list) and any(
        isinstance(b, Mapping) and b.get("type") in {"thinking", "reasoning"} for b in c
    )


def extract_steered_entries(
    payload: Mapping[str, Any], emitted: set[str]
) -> list[dict[str, Any]]:
    """Collect newly consumed lc_steer metadata dicts emitted inside graph updates."""
    entries: list[dict[str, Any]] = []
    for upd in payload.values():
        msgs = upd.get("messages") if isinstance(upd, Mapping) else None
        for msg in msgs if isinstance(msgs, list | tuple) else ():
            ak = getattr(msg, "additional_kwargs", None)
            if (
                isinstance(ak, Mapping)
                and isinstance(e := ak.get("lc_steer"), Mapping)
                and (sid := str(e.get("id") or ""))
                and sid not in emitted
            ):
                emitted.add(sid)
                entries.append(dict(e))
    return entries


class RunStreamTracker:
    """Stateful translator converting LangGraph subgraph stream frames into HarnessEvents."""

    def __init__(self, allowance: CjkAllowance) -> None:
        self._allowance = allowance
        self.think_sanitizer = CjkStreamSanitizer(allowance)
        self.token_sanitizer = CjkStreamSanitizer(allowance)
        self.interrupted = False
        self.emitted_steers: set[str] = set()
        self._step_idx = 0
        self._seg_start = time.perf_counter()
        self._ns_starts: dict[tuple[Any, ...], float] = {(): self._seg_start}
        self._seg_steps: list[dict[str, Any]] = []
        self._active_tasks: dict[str, str] = {}
        self._ns_map: dict[tuple[Any, ...], tuple[str, str | None]] = {}
        self.last_assistant_text: str = ""

    def reset_clock(self) -> None:
        self._seg_start = time.perf_counter()
        self._ns_starts = {(): self._seg_start}

    def rotate_segment(self) -> dict[str, Any] | None:
        summary = self.build_trace()
        self._seg_steps.clear()
        self.last_assistant_text = ""
        self.reset_clock()
        return summary

    def build_trace(self) -> dict[str, Any] | None:
        if not self._seg_steps:
            return None
        return {
            "duration_ms": max(0, round((time.perf_counter() - self._seg_start) * 1000)),
            "input_tokens": sum(int(s.get("input_tokens") or 0) for s in self._seg_steps),
            "output_tokens": sum(int(s.get("output_tokens") or 0) for s in self._seg_steps),
            "steps": list(self._seg_steps),
        }

    def resolve_subagent(
        self, ns: tuple[Any, ...], meta: Mapping[str, Any] | None = None
    ) -> tuple[str | None, str | None]:
        if meta is not None:
            self._ns_starts.setdefault(ns, time.perf_counter())
            p = meta.get("lc_subagent_tool_call_id")
            pid = p if isinstance(p, str) and p else None
            a = meta.get("lc_agent_name")
            ag = a if isinstance(a, str) and a else self._active_tasks.get(pid or "", "")
            if ns and (ag or pid):
                self._ns_map[ns] = (ag or str(ns[0]).split(":", 1)[0] or "subagent", pid)
        if not ns:
            return None, None
        if ns in self._ns_map:
            return self._ns_map[ns]
        if len(self._active_tasks) == 1:
            tid, tname = next(iter(self._active_tasks.items()))
            return tname, tid
        return str(ns[0]).split(":", 1)[0] or str(ns[0]), None

    def extract_message_events(
        self, ns: tuple[Any, ...], chunk: object, meta: object
    ) -> list[HarnessEvent]:
        sub_n = self.resolve_subagent(ns, meta if isinstance(meta, Mapping) else {})[0]
        return extract_chunk_events(chunk, sub_n, self.think_sanitizer, self.token_sanitizer)

    def extract_update_events(
        self, ns: tuple[Any, ...], payload: Mapping[str, Any]
    ) -> list[HarnessEvent]:
        if "__interrupt__" in payload:
            raw_i = payload["__interrupt__"]
            if (
                isinstance(raw_i, tuple | list) and raw_i
                and isinstance(val := getattr(raw_i[0], "value", raw_i[0]), Mapping)
            ):
                self.interrupted = True
                return [HarnessEvent("interrupt", dict(val))]
            return []
        sub_lbl, pid = self.resolve_subagent(ns)
        extra = {k: v for k, v in (("subagent", sub_lbl), ("parent_id", pid)) if v}
        evs: list[HarnessEvent] = []
        if isinstance(m_upd := payload.get("model"), Mapping):
            now = time.perf_counter()
            step_ms = max(0, round((now - self._ns_starts.get(ns, self._seg_start)) * 1000))
            self._ns_starts[ns], t_starts = now, []
            for msg in m_upd.get("messages") or []:
                self._step_idx += 1
                in_tok, out_tok = extract_token_usage(msg)
                raw_tcs = getattr(msg, "tool_calls", None) or []
                tcs = [c for c in raw_tcs if isinstance(c, Mapping)]
                step_thk = extract_thinking(msg, self._allowance)
                if not ns:
                    raw_c = getattr(msg, "content", None)
                    txt_parts = (
                        [raw_c] if isinstance(raw_c, str)
                        else [
                            str(b.get("text") or "")
                            for b in (raw_c if isinstance(raw_c, list) else ())
                            if isinstance(b, Mapping) and b.get("type") == "text"
                        ]
                    )
                    if txt := "\n".join(p for p in txt_parts if p).strip():
                        self.last_assistant_text = self._allowance.strip_unallowed_cjk(txt).strip()
                step_d = {
                    "step_index": self._step_idx, "duration_ms": step_ms, "subagent": sub_lbl,
                    "input_tokens": in_tok, "output_tokens": out_tok,
                    "has_thinking": bool(step_thk) or has_thinking(msg), "thinking": step_thk,
                    "tool_names": [str(tc["name"]) for tc in tcs if tc.get("name")],
                    "tool_call_ids": [str(tc["id"]) for tc in tcs if tc.get("id")],
                }
                self._seg_steps.append(step_d)
                evs.append(HarnessEvent("model_step", step_d))
                for tc in tcs:
                    tid, tname = str(tc.get("id") or ""), str(tc.get("name") or "")
                    targs = (
                        truncate_tool_args(ra)
                        if isinstance(ra := tc.get("args"), Mapping)
                        else {}
                    )
                    if not ns and tname == "task" and tid:
                        self._active_tasks[tid] = str(targs.get("subagent_type") or "subagent")
                    t_starts.append(HarnessEvent(
                        "tool_start", {"id": tid, "name": tname, "args": targs, **extra}
                    ))
            evs.extend(t_starts)
        if isinstance(t_upd := payload.get("tools"), Mapping):
            for msg in t_upd.get("messages") or []:
                tid = str(getattr(msg, "tool_call_id", "") or "")
                name = str(getattr(msg, "name", "") or "")
                if not ns:
                    self._active_tasks.pop(tid, None)
                rc_val, lim = getattr(msg, "content", ""), (16000 if name == "task" else 4000)
                out = (rc_val if isinstance(rc_val, str) else str(rc_val))[:lim]
                st = str(getattr(msg, "status", "success") or "success")
                evs.append(HarnessEvent(
                    "tool_end", {"id": tid, "name": name, "status": st, "output": out, **extra}
                ))
            if isinstance(todos := t_upd.get("todos"), list):
                evs.append(HarnessEvent("todo_update", {"todos": todos}))
            self._ns_starts[ns] = time.perf_counter()
        return evs
