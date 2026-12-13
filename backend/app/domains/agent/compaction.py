"""Conversation history estimation and structured LLM compaction helpers."""

from __future__ import annotations

import math
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import HumanMessage, SystemMessage

_BASE_PROMPT_OVERHEAD_TOKENS = 1_200
_IMAGE_BLOCK_TOKENS = 256
_CJK_TOKEN_RE = re.compile(r"[\uac00-\ud7a3\u1100-\u11ff\u3130-\u318f\u4e00-\u9fff\u3040-\u30ff]")
_DATA_URL_RE = re.compile(r"data:image/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]{128,}")
_SUMMARY_SYSTEM_PROMPT = (
    "You are an expert coding-agent context compactor.\n"
    "Compress the conversation transcript below into a concise, accurate handoff summary "
    "in Korean (한국어) so work can continue seamlessly without losing technical truth.\n\n"
    "Rules:\n"
    "- Preserve exact file paths, symbol/function names, shell commands, test counts, "
    "and error text verbatim.\n"
    "- Never invent unverified results; mark unresolved items explicitly.\n"
    "- Structure the output strictly with these Markdown headings:\n"
    "  ## 세션 목표 (Session Intent)\n"
    "  ## 핵심 결정 및 맥락 (Key Decisions & Context)\n"
    "  ## 수정된 파일 및 산출물 (Modified Files & Artifacts)\n"
    "  ## 검증 상태 및 다음 단계 (Verification & Next Steps)"
)


@dataclass(frozen=True)
class CompactionOutcome:
    """Result of summarizing an active conversation slice."""

    summary: str
    before_tokens: int
    after_tokens: int
    compacted_messages: int
    focus: str | None = None


def estimate_text_tokens(text: str) -> int:
    """Estimate token count with CJK-aware weights, skipping inline base64 data URLs."""
    if not text:
        return 0
    cleaned = _DATA_URL_RE.sub("", text) if "data:image/" in text else text
    if not cleaned:
        return _IMAGE_BLOCK_TOKENS
    cjk = len(_CJK_TOKEN_RE.findall(cleaned))
    other = len(cleaned) - cjk
    return max(1, math.ceil(cjk / 1.5 + other / 4.0))


def estimate_message_content_tokens(content: object) -> int:
    """Estimate token count for a LangChain message content field (str or multimodal blocks)."""
    if isinstance(content, str):
        return estimate_text_tokens(content)
    if isinstance(content, list):
        total = 0
        for item in content:
            if isinstance(item, str):
                total += estimate_text_tokens(item)
            elif isinstance(item, Mapping):
                btype = str(item.get("type") or "")
                if btype == "image_url" or "image_url" in item:
                    total += _IMAGE_BLOCK_TOKENS
                else:
                    txt = item.get("text") or item.get("thinking")
                    if isinstance(txt, str) and txt:
                        total += estimate_text_tokens(txt)
        return total
    return estimate_text_tokens(str(content or ""))


def _clip_middle(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    head = max(200, int(limit * 0.65))
    tail = max(100, limit - head - 24)
    return f"{text[:head]}\n...[중략 {len(text) - head - tail}자]...\n{text[-tail:]}"


def format_transcript_for_compaction(
    messages: Sequence[tuple[str, str]], *, max_chars: int = 48_000
) -> str:
    """Format conversation messages cleanly while bounding total characters sent to summarizer."""
    non_empty = [(r.strip() or "user", c.strip()) for r, c in messages if c and c.strip()]
    if not non_empty:
        return ""
    blocks = [f"[{role}]\n{content}" for role, content in non_empty]
    joined = "\n\n---\n\n".join(blocks)
    if len(joined) <= max_chars:
        return joined

    per_entry_cap = max(800, max_chars // max(len(non_empty), 1))
    trimmed = [f"[{role}]\n{_clip_middle(content, per_entry_cap)}" for role, content in non_empty]
    joined_trimmed = "\n\n---\n\n".join(trimmed)
    if len(joined_trimmed) <= max_chars:
        return joined_trimmed
    return _clip_middle(joined_trimmed, max_chars)


def _extract_model_text(content: object) -> str:
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str) and item.strip():
                parts.append(item.strip())
            elif isinstance(item, Mapping) and item.get("type") == "text":
                txt = item.get("text")
                if isinstance(txt, str) and txt.strip():
                    parts.append(txt.strip())
        return "\n\n".join(parts).strip()
    return ""


def _fallback_summary(messages: Sequence[tuple[str, str]], focus: str | None) -> str:
    lines = ["## 세션 목표 (Session Intent)"]
    first_user = next((c.strip() for r, c in messages if r == "user" and c.strip()), None)
    lines.append(first_user[:400] if first_user else "이전 세션 요청 정리")
    lines.append("\n## 핵심 결정 및 맥락 (Key Decisions & Context)")
    if focus:
        lines.append(f"- 집중 보존 기준: {focus}")
    recent = [(r, c.strip()) for r, c in messages[-4:] if c.strip()]
    for role, txt in recent:
        one_line = " ".join(txt.splitlines())[:240]
        lines.append(f"- [{role}] {one_line}")
    lines.append("\n## 수정된 파일 및 산출물 (Modified Files & Artifacts)\n- (대화 요약 기준)")
    lines.append(
        "\n## 검증 상태 및 다음 단계 (Verification & Next Steps)\n- 압축된 요약에서 이어서 진행"
    )
    return "\n".join(lines)


async def compact_conversation_history(
    model: BaseChatModel,
    messages: Sequence[tuple[str, str]],
    *,
    focus: str | None = None,
    before_tokens_hint: int | None = None,
) -> CompactionOutcome:
    """Summarize *messages* via *model* into a structured handoff anchor."""
    non_empty = [(r, c) for r, c in messages if c and c.strip()]
    clean_focus = focus.strip() if isinstance(focus, str) and focus.strip() else None
    est_before = (
        sum(estimate_text_tokens(c) + 12 for _, c in non_empty) + _BASE_PROMPT_OVERHEAD_TOKENS
    )
    before_tokens = max(before_tokens_hint or 0, est_before)

    transcript = format_transcript_for_compaction(non_empty)
    focus_clause = (
        "\n\n<focus_instruction>\n특히 다음 관점을 우선 보존하세요: "
        f"{clean_focus}\n</focus_instruction>"
        if clean_focus
        else ""
    )
    user_prompt = (
        f"아래 대화 기록({len(non_empty)}개 메시지)을 구조화된 한국어 요약으로 압축해주세요."
        f"{focus_clause}\n\n<conversation_transcript>\n{transcript}\n</conversation_transcript>"
    )
    result = await model.ainvoke(
        [SystemMessage(content=_SUMMARY_SYSTEM_PROMPT), HumanMessage(content=user_prompt)]
    )
    summary = _extract_model_text(getattr(result, "content", ""))
    if not summary:
        summary = _fallback_summary(non_empty, clean_focus)

    after_tokens = estimate_text_tokens(summary) + _BASE_PROMPT_OVERHEAD_TOKENS
    return CompactionOutcome(
        summary=summary,
        before_tokens=before_tokens,
        after_tokens=after_tokens,
        compacted_messages=len(non_empty),
        focus=clean_focus,
    )
