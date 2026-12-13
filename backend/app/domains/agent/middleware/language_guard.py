from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Mapping, Sequence
from contextlib import suppress
from typing import Any

from langchain.agents.middleware import AgentMiddleware
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from langgraph.errors import GraphBubbleUp, NodeCancelledError
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.types import Command

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.sandbox import cjk_guard as cg
from backend.app.shared import fs
from backend.app.shared.errors import PathEscapeError

logger = logging.getLogger(__name__)
_OBS_TOOLS = frozenset({"read_file", "grep", "ls", "glob"})
_STRUCT_TOOLS = frozenset({"ask_user", "write_todos", "task"})


def _msg_text(msg: object) -> str:
    c = getattr(msg, "content", None)
    if isinstance(c, str):
        return c
    return "" if not isinstance(c, list) else "\n".join(
        p for i in c if isinstance(i, str | Mapping)
        and (p := (i if isinstance(i, str) else str(i.get("text") or i.get("thinking") or "")))
    )

def _sync_allowance(allowance: cg.CjkAllowance, messages: Sequence[object]) -> None:
    if allowance.allow_all:
        return
    seen = allowance.synced_keys
    for m in messages:
        if isinstance(m, HumanMessage):
            msg_id = getattr(m, "id", None)
            if isinstance(msg_id, str) and msg_id:
                key: tuple[object, ...] = ("H", msg_id)
                if key in seen:
                    continue
                seen.add(key)
                allowance.absorb_user_text(_msg_text(m))
            else:
                txt = _msg_text(m)
                key = ("H", hash(txt), len(txt))
                if key in seen:
                    continue
                seen.add(key)
                allowance.absorb_user_text(txt)
            if allowance.allow_all:
                return
        elif (
            isinstance(m, ToolMessage) and getattr(m, "status", None) != "error"
            and str(getattr(m, "name", "") or "") in _OBS_TOOLS
        ):
            msg_id = getattr(m, "id", None)
            if isinstance(msg_id, str) and msg_id:
                key = ("T", msg_id)
                if key in seen:
                    continue
                seen.add(key)
                allowance.absorb_workspace_text(_msg_text(m))
            else:
                txt = _msg_text(m)
                key = ("T", hash(txt), len(txt))
                if key in seen:
                    continue
                seen.add(key)
                allowance.absorb_workspace_text(txt)

def _san_block(b: object, alw: cg.CjkAllowance) -> str | dict[str, object]:
    if isinstance(b, str):
        return alw.strip_unallowed_cjk(b)
    if isinstance(b, Mapping):
        return {
            k: alw.strip_unallowed_cjk(v) if k in {"text", "thinking"} and isinstance(v, str) else v
            for k, v in b.items()
        }
    return str(b)

def _sanitize_ai(msg: AIMessage, alw: cg.CjkAllowance) -> AIMessage:
    if alw.allow_all:
        return msg
    c = msg.content
    nc: Any = (
        alw.strip_unallowed_cjk(c) if isinstance(c, str)
        else ([_san_block(b, alw) for b in c] if isinstance(c, list) else c)
    )
    kw = dict(msg.additional_kwargs)
    if isinstance(r := kw.get("reasoning_content"), str) and r:
        kw["reasoning_content"] = alw.strip_unallowed_cjk(r)
    if nc == c and kw == msg.additional_kwargs:
        return msg
    return msg.model_copy(update={"content": nc, "additional_kwargs": kw})

def _existing_cjk(cat: rc.RunCatalog, raw_vpath: str) -> set[str]:
    clean = "/" + raw_vpath.strip().lstrip("/")
    if fs.has_virtual_prefix(clean, "skills"):
        return set()
    if fs.has_virtual_prefix(clean, "artifacts"):
        base, rel = cat.artifacts_dir, clean.removeprefix("/artifacts")
    elif fs.has_virtual_prefix(clean, "memories/project"):
        base, rel = cat.project_memory_dir, clean.removeprefix("/memories/project")
    else:
        base, rel = cat.workspace_path, clean
    with suppress(OSError, PathEscapeError):
        if (
            base and (t := fs.resolve_confined(base.resolve(), rel, reject_root=True)).is_file()
            and b"\x00" not in (raw := t.read_bytes()[:512_000])
        ):
            return cg.extract_cjk_han_chars(raw.decode("utf-8", errors="ignore"))
    return set()

def _nested_str(val: object) -> str:
    if isinstance(val, str):
        return val
    if isinstance(val, Mapping):
        return "\n".join(_nested_str(v) for v in val.values())
    return "\n".join(_nested_str(v) for v in val) if isinstance(val, list | tuple) else ""

def _rej(tool: str, bad: list[str], hint: str) -> str:
    smp = f"{''.join(bad[:8])}..." if len(bad) > 8 else "".join(bad)
    return f"Tool `{tool}` rejected: unexpected CJK Han (`{smp}`). {hint}"


class LanguageGuardMiddleware(AgentMiddleware):
    async def awrap_model_call(
        self, request: ModelRequest, handler: Callable[[ModelRequest], Awaitable[ModelResponse]]
    ) -> ModelResponse:
        cat = rc.RunContext.current_or_none()
        alw = cat.cjk_allowance if cat and cat.cjk_allowance else cg.CjkAllowance()
        _sync_allowance(alw, request.messages)
        if not alw.allow_all:
            san: list[BaseMessage] = [
                _sanitize_ai(m, alw) if isinstance(m, AIMessage) else m for m in request.messages
            ]
            if any(a is not b for a, b in zip(san, request.messages, strict=True)):
                request = request.override(messages=san)
        return await handler(request)

    async def awrap_tool_call(
        self, request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        cat = rc.RunContext.current_or_none()
        if cat is None or cat.cjk_allowance is None:
            return await handler(request)
        alw, tname = cat.cjk_allowance, str(request.tool_call.get("name") or "")
        if isinstance(st := getattr(request, "state", None), Mapping) and isinstance(
            msgs := st.get("messages"), Sequence
        ):
            _sync_allowance(alw, msgs)
        raw_a = request.tool_call.get("args")
        args: Mapping[str, object] = raw_a if isinstance(raw_a, Mapping) else {}
        if rej := await self._validate(cat, alw, tname, args):
            ev = "agent.language_guard_blocked"
            logger.info(ev, extra={"event": ev, "session_id": cat.session_id, "tool": tname})
            return rc.tool_err(request, rej)
        try:
            res = await handler(request)
        except (GraphBubbleUp, NodeCancelledError, asyncio.CancelledError):
            raise
        if isinstance(res, ToolMessage):
            if tname in _OBS_TOOLS and getattr(res, "status", None) != "error":
                alw.absorb_workspace_text(_msg_text(res))
            elif (
                tname == "task" and isinstance(res.content, str) and not alw.allow_all
                and (cleaned := alw.strip_unallowed_cjk(res.content)) != res.content
            ):
                return res.model_copy(update={"content": cleaned})
        return res

    async def _validate(
        self, cat: rc.RunCatalog, alw: cg.CjkAllowance, tname: str, args: Mapping[str, object]
    ) -> str | None:
        if tname in {"grep", "execute"}:
            is_g = tname == "grep"
            val = str(args.get("pattern" if is_g else "command") or "")
            fn = cg.detect_broken_grep_pattern if is_g else cg.detect_broken_shell_cjk_regex
            if err := fn(val):
                return err
            hint = "Use English or Korean literals." if is_g else "Rewrite in English/Korean."
            return _rej(tname, bad, hint) if (bad := alw.find_unallowed_chars(val)) else None
        if tname in {"write_file", "edit_file"}:
            txt = str(args.get("content" if tname == "write_file" else "new_string") or "")
            if txt and not alw.allow_all:
                fp = str(args.get("file_path") or "")
                existing = await asyncio.to_thread(_existing_cjk, cat, fp)
                if bad := alw.find_unallowed_chars(txt, extra_allowed=existing):
                    return _rej(f"{tname} ({fp})", bad, "Use English or Korean (`한국어`).")
        elif tname in _STRUCT_TOOLS and (bad := alw.find_unallowed_chars(_nested_str(args))):
            return _rej(tname, bad, "Use Korean (`한국어`) and English.")
        return None
