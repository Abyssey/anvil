"""SSE stream persistence & telemetry coordinator for session runs."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from typing import Literal

from backend.app.domains.agent import DeepAgentHarness, HarnessEvent
from backend.app.domains.sessions import entities as e
from backend.app.domains.sessions.repository import SessionRepository, append_session_message

logger = logging.getLogger(__name__)
_VERIFICATION_STAMPS = frozenset({"passed", "failed", "none", "not_needed"})
_SKIP_ANSWER_TEXT = "(건너뜀 — 추천안으로 진행)"
VerificationStamp = Literal["passed", "failed", "none", "not_needed"]


@dataclass(frozen=True)
class TurnFlushSnapshot:
    """Turn-level metadata attached when persisting a flushed assistant message."""

    checkpoint_id: str | None = None
    changed_files: list[str] = field(default_factory=list)
    verification_stamp: VerificationStamp | None = None
    trace: e.TurnTrace | None = None


def _format_single_answer(answer: e.QuestionAnswer | None) -> str:
    if answer is None or answer.skipped:
        return _SKIP_ANSWER_TEXT
    return (
        (answer.custom_text or "").strip()
        or (answer.selected_option or "").strip()
        or _SKIP_ANSWER_TEXT
    )


def format_qa_answer(
    questions: list[e.UserQuestionItem],
    decision: str,
    answers: list[e.QuestionAnswer],
    feedback: str | None,
) -> str:
    """Render user_question HITL responses into a durable user chat message."""
    if decision == "skip" and not answers and len(questions) > 1:
        lines = (f"{index}. {question.question}" for index, question in enumerate(questions, 1))
        return "\n".join(["질문 건너뜀 (추천안으로 진행)", *lines])
    answers_by_question = {answer.question.strip(): answer for answer in reversed(answers)}
    pairs = [
        (
            question.question,
            _format_single_answer(
                answers[index]
                if index < len(answers)
                else answers_by_question.get(question.question.strip())
            ),
        )
        for index, question in enumerate(questions)
    ] or [(answer.question, _format_single_answer(answer)) for answer in answers]
    rendered = (
        f"Q. {pairs[0][0]}\nA. {pairs[0][1]}"
        if len(pairs) == 1
        else "\n".join(f"{index}. Q. {q}\n   A. {a}" for index, (q, a) in enumerate(pairs, 1))
    )
    if feedback and feedback.strip():
        return f"{rendered}\n\n추가 메모: {feedback.strip()}"
    return rendered


def _parse_stamp(raw_value: object) -> VerificationStamp | None:
    if isinstance(raw_value, str) and raw_value in _VERIFICATION_STAMPS:
        return raw_value  # type: ignore[return-value]
    return None


def _extract_string_list(raw_value: object) -> list[str]:
    if not isinstance(raw_value, list):
        return []
    return [str(path) for path in raw_value if isinstance(path, str)]


def _build_turn_trace(
    raw_trace: object, steps: list[e.ModelStepMetric], started_at: float
) -> e.TurnTrace | None:
    if isinstance(raw_trace, dict):
        with contextlib.suppress(ValueError):
            return e.TurnTrace.model_validate(raw_trace)
        return None
    if not steps:
        return None
    duration_ms = max(0, round((time.perf_counter() - started_at) * 1000))
    return e.TurnTrace(
        duration_ms=duration_ms,
        input_tokens=sum(step.input_tokens for step in steps),
        output_tokens=sum(step.output_tokens for step in steps),
        steps=list(steps),
    )


def _record_tool_event(
    event_name: str,
    payload: dict[str, object],
    tool_records: dict[str, e.ToolCallRecord],
    tool_started_at: dict[str, float],
) -> None:
    if event_name == "tool_start":
        tool_id = str(payload.get("id") or uuid.uuid4().hex[:8])
        raw_parent = payload.get("parent_id")
        tool_started_at[tool_id] = time.perf_counter()
        tool_records[tool_id] = e.ToolCallRecord(
            id=tool_id,
            name=str(payload.get("name") or ""),
            args=dict(raw_args) if isinstance(raw_args := payload.get("args"), dict) else {},
            subagent=sub if isinstance(sub := payload.get("subagent"), str) else None,
            parent_id=raw_parent if isinstance(raw_parent, str) and raw_parent else None,
        )
        return
    tool_id = str(payload.get("id") or "")
    started = tool_started_at.get(tool_id)
    duration_ms = (
        max(0, round((time.perf_counter() - started) * 1000)) if started is not None else None
    )
    if duration_ms is not None:
        payload["duration_ms"] = duration_ms
    if existing := tool_records.get(tool_id):
        if existing.parent_id and "parent_id" not in payload:
            payload["parent_id"] = existing.parent_id
        updates = {
            "output": str(payload.get("output") or ""),
            "status": str(payload.get("status") or "success"),
            "duration_ms": duration_ms,
        }
        tool_records[tool_id] = existing.model_copy(update=updates)


async def _close_raw_stream(raw_stream: object) -> None:
    if callable(aclose := getattr(raw_stream, "aclose", None)):
        try:
            await aclose()
        except (Exception, asyncio.CancelledError, GeneratorExit):
            logger.debug("sse.raw_stream_close_failed", exc_info=True)


class SessionStreamOrchestrator:
    """Bridge harness SSE events to SQLite message persistence & walkthrough sync."""

    def __init__(
        self,
        *,
        repo: SessionRepository,
        harness: DeepAgentHarness,
        sync_walkthrough: Callable[[str, str], Awaitable[None]],
    ) -> None:
        self._repo = repo
        self._harness = harness
        self._sync_walkthrough = sync_walkthrough

    async def run_stream(
        self, session: e.Session, raw_stream: AsyncIterator[HarnessEvent], model: str = ""
    ) -> AsyncIterator[e.StreamEvent]:
        """Translate HarnessEvents into StreamEvents and shield final persistence cleanup."""
        thinking_chunks: list[str] = []
        token_chunks: list[str] = []
        model_steps: list[e.ModelStepMetric] = []
        tool_records: dict[str, e.ToolCallRecord] = {}
        tool_started_at: dict[str, float] = {}
        pending_interrupt: e.PendingInterrupt | None = None
        turn_checkpoint_id: str | None = None
        turn_stamp: VerificationStamp | None = None
        turn_trace: e.TurnTrace | None = None
        turn_changed_files: list[str] = []
        had_error = False
        was_cancelled = False
        started_at = time.perf_counter()
        logger.info("sse.start", extra={"event": "sse.start", "model": model})

        def _elapsed_ms() -> float:
            return round((time.perf_counter() - started_at) * 1000, 2)

        async def _flush_assistant_turn(
            terminal_status: str,
            snapshot: TurnFlushSnapshot,
            *,
            include_trace_only: bool = False,
        ) -> e.ChatMessage | None:
            content_text = "".join(token_chunks).strip()
            thinking_text = "".join(thinking_chunks).strip()
            finalized_tools = [
                record.model_copy(update={"status": terminal_status})
                if record.status == "running"
                else record
                for record in tool_records.values()
            ]
            has_content = bool(
                content_text
                or thinking_text
                or finalized_tools
                or snapshot.checkpoint_id is not None
                or (include_trace_only and snapshot.trace is not None)
            )
            if not has_content:
                return None
            return await append_session_message(
                self._repo,
                session.id,
                "assistant",
                content_text,
                thinking=thinking_text,
                tool_calls=finalized_tools,
                checkpoint_id=snapshot.checkpoint_id,
                changed_files=list(snapshot.changed_files),
                verification_stamp=snapshot.verification_stamp,
                trace=snapshot.trace,
            )

        try:
            async for harness_event in raw_stream:
                payload, event_name = dict(harness_event.data), harness_event.event
                if event_name in ("thinking", "token"):
                    target_buffer = thinking_chunks if event_name == "thinking" else token_chunks
                    target_buffer.append(str(payload.get("text") or ""))
                elif event_name == "model_step":
                    with contextlib.suppress(ValueError):
                        model_steps.append(e.ModelStepMetric.model_validate(payload))
                elif event_name in ("tool_start", "tool_end"):
                    _record_tool_event(event_name, payload, tool_records, tool_started_at)
                elif event_name == "interrupt":
                    pending_interrupt = e.PendingInterrupt.model_validate(payload)
                    logger.info(
                        "sse.interrupt",
                        extra={"event": "sse.interrupt", "kind": pending_interrupt.kind},
                    )
                elif event_name == "steer_applied":
                    raw_seg_cid = payload.get("segment_checkpoint_id")
                    seg_cid = raw_seg_cid if isinstance(raw_seg_cid, str) and raw_seg_cid else None
                    seg_trace = _build_turn_trace(
                        payload.get("segment_trace"), model_steps, started_at
                    )
                    segment_snapshot = TurnFlushSnapshot(
                        checkpoint_id=seg_cid,
                        changed_files=_extract_string_list(payload.get("segment_changed_files")),
                        verification_stamp=_parse_stamp(payload.get("segment_verification_stamp")),
                        trace=seg_trace,
                    )
                    flushed_msg = await _flush_assistant_turn(
                        "success", segment_snapshot, include_trace_only=True
                    )
                    for collection in (
                        thinking_chunks, token_chunks, tool_records, tool_started_at, model_steps
                    ):
                        collection.clear()
                    raw_messages = payload.get("messages")
                    user_messages = [
                        (
                            await append_session_message(self._repo, session.id, "user", text_val)
                        ).model_dump(mode="json")
                        for entry in (raw_messages if isinstance(raw_messages, list) else ())
                        if isinstance(entry, dict)
                        and (text_val := str(entry.get("content") or "").strip())
                    ]
                    flushed_payload = flushed_msg.model_dump(mode="json") if flushed_msg else None
                    payload = {"flushed_assistant": flushed_payload, "user_messages": user_messages}
                elif event_name == "turn_meta":
                    raw_cid = payload.get("checkpoint_id")
                    if isinstance(raw_cid, str) and raw_cid:
                        turn_checkpoint_id = raw_cid
                    if isinstance(raw_changed := payload.get("changed_files"), list):
                        turn_changed_files = _extract_string_list(raw_changed)
                    turn_stamp = _parse_stamp(payload.get("verification_stamp")) or turn_stamp
                    if isinstance(raw_tr := payload.get("trace"), dict):
                        turn_trace = _build_turn_trace(raw_tr, [], started_at)
                elif event_name == "diff_changed":
                    await self._sync_walkthrough(session.id, session.workspace_path)
                elif event_name == "error":
                    had_error = True
                    error_code = str(payload.get("code") or "AGENT_ERROR")
                    logger.warning(
                        "sse.error", extra={"event": "sse.error", "error_code": error_code}
                    )
                yield e.StreamEvent(event=event_name, data=payload)
        except (asyncio.CancelledError, GeneratorExit):
            was_cancelled = True
            logger.info("sse.cancelled", extra={
                "event": "sse.cancelled",
                "tool_count": len(tool_records),
                "duration_ms": _elapsed_ms(),
            })
            raise
        except Exception:
            had_error = True
            logger.error("sse.error", exc_info=True, extra={
                "event": "sse.error",
                "tool_count": len(tool_records),
                "duration_ms": _elapsed_ms(),
            })
            raise
        finally:
            async def _finalize_stream() -> e.SessionStatus:
                await _close_raw_stream(raw_stream)
                checkpoint_id, changed_files = turn_checkpoint_id, turn_changed_files
                if checkpoint_id is None:
                    recovered_cid, recovered_files = await self._harness.finalize_pending_capture(
                        session.id
                    )
                    if recovered_cid is not None:
                        checkpoint_id, changed_files = recovered_cid, recovered_files
                terminal_status = (
                    "cancelled" if was_cancelled else ("error" if had_error else "success")
                )
                final_snapshot = TurnFlushSnapshot(
                    checkpoint_id=checkpoint_id,
                    changed_files=changed_files,
                    verification_stamp=turn_stamp,
                    trace=turn_trace or _build_turn_trace(None, model_steps, started_at),
                )
                await _flush_assistant_turn(terminal_status, final_snapshot)
                for unconsumed in self._harness.pop_unconsumed_steers(session.id) or ():
                    if text_val := str(getattr(unconsumed, "raw_content", "") or "").strip():
                        await append_session_message(self._repo, session.id, "user", text_val)
                next_status = (
                    e.SessionStatus.IDLE if was_cancelled
                    else e.SessionStatus.AWAITING_APPROVAL if pending_interrupt
                    else e.SessionStatus.ERROR if had_error
                    else e.SessionStatus.IDLE
                )
                await self._repo.patch_session(
                    session.id,
                    status=next_status,
                    pending_interrupt=None if was_cancelled else pending_interrupt,
                )
                return next_status

            finalize_task = asyncio.create_task(_finalize_stream())
            pending_cancel: asyncio.CancelledError | None = None
            while True:
                try:
                    final_status = await asyncio.shield(finalize_task)
                    break
                except asyncio.CancelledError as exc:
                    pending_cancel = exc
            logger.info("sse.complete", extra={
                "event": "sse.complete",
                "status": final_status.value,
                "tool_count": len(tool_records),
                "duration_ms": _elapsed_ms(),
            })
            if pending_cancel is not None:
                raise pending_cancel
