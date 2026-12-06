"""HITL ask_user tool for interactive clarifying questions via LangGraph interrupt."""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence

from langchain_core.tools import StructuredTool
from langgraph.types import interrupt
from pydantic import BaseModel, Field

_REC_RE = re.compile(r"^\s*\(recommended\)\s*", re.IGNORECASE)
_SKIPPED = "(skipped — use recommended default)"
_ASK_DESC = (
    "Pause and ask 1-5 concise single-choice clarifying questions. Put the recommended "
    "choice first (`recommended=true`) and omit 'Other' (added automatically by the UI)."
)


class AskUserOptionInput(BaseModel):
    label: str = Field(min_length=1)
    description: str | None = None
    recommended: bool = False


class AskUserQuestionInput(BaseModel):
    question: str = Field(min_length=1)
    options: list[AskUserOptionInput] = Field(min_length=2, max_length=6)


class AskUserArgs(BaseModel):
    questions: list[AskUserQuestionInput] = Field(min_length=1, max_length=5)


def _pick_answer(idx: int, qt: str, answers: Sequence[object]) -> str:
    cand = answers[idx] if idx < len(answers) and isinstance(answers[idx], Mapping) else next(
        (
            c for c in answers
            if isinstance(c, Mapping) and str(c.get("question") or "").strip() == qt
        ),
        None,
    )
    if not isinstance(cand, Mapping) or cand.get("skipped"):
        return _SKIPPED
    ct = str(cand.get("custom_text") or "").strip()
    return ct or str(cand.get("selected_option") or "").strip() or _SKIPPED


def _ask_user_impl(questions: list[AskUserQuestionInput]) -> str:
    norm: list[dict[str, object]] = []
    for item in questions:
        opts, rec_seen = [], False
        for opt in item.options:
            raw = opt.label.strip()
            is_rec = (opt.recommended or bool(_REC_RE.match(raw))) and not rec_seen
            rec_seen = rec_seen or is_rec
            entry: dict[str, object] = {
                "label": _REC_RE.sub("", raw).strip() or raw, "recommended": is_rec
            }
            if desc := (opt.description or "").strip():
                entry["description"] = desc
            opts.append(entry)
        norm.append({"question": item.question.strip(), "options": opts})
    summary = str(norm[0]["question"]) if norm else "Clarification required"
    resumed = interrupt({"kind": "user_question", "summary": summary, "questions": norm})
    if not isinstance(resumed, Mapping):
        return f"User response: {resumed}"
    raw_ans, fb = resumed.get("answers"), str(resumed.get("feedback") or "").strip()
    answers: Sequence[object] = raw_ans if isinstance(raw_ans, list) else ()
    if str(resumed.get("decision") or "answer").lower() == "skip" and not answers:
        note = "User skipped the clarifying questions. Proceed using your recommended defaults."
        return f"{note}\nAdditional note: {fb}" if fb else note
    lines = ["User answered clarifying questions:"]
    for idx, q in enumerate(norm):
        qt = str(q.get("question") or "")
        lines.extend((f"{idx + 1}. Q: {qt}", f"   A: {_pick_answer(idx, qt, answers)}"))
    return "\n".join([*lines, *([f"Additional feedback: {fb}"] if fb else [])])


def build_ask_user_tool() -> StructuredTool:
    """Create the StructuredTool instance binding ask_user to LangGraph interrupts."""
    return StructuredTool.from_function(
        func=_ask_user_impl, name="ask_user", description=_ASK_DESC, args_schema=AskUserArgs
    )
