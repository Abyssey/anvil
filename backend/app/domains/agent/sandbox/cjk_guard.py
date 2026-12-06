from __future__ import annotations

import re
from dataclasses import dataclass, field

_AFFIRMATIVE_KO_RE = re.compile(
    r"(?:중국어|간체자?|번체자?|한자)(?:로|으로)\s*(?:작성|번역|답변|답해|출력|설명|정리|표기|변환|바꿔|말해|써)"
)
_AFFIRMATIVE_EN_RE = re.compile(
    r"\b(?:write|respond|reply|answer|translate|output|explain)\s+(?:it\s+|this\s+|all\s+)?"
    r"(?:in|into|to)\s+(?:simplified\s+|traditional\s+)?(?:chinese|mandarin|hanja)\b", re.I,
)
_NEGATIVE_META_RE = re.compile(
    r"(?:중국어|간체자?|번체자?|한자)[^\n]{0,24}(?:나오지|쓰지\s*마|금지|제거|지워|삭제|빼|없애|말고|마세요|오류|버그|꼬이)"
    r"|(?:\bno\b|\bavoid\b|\bwithout\b|\bnever\b|\bstop\b)\s+(?:using\s+|outputting\s+)?"
    r"(?:simplified\s+|traditional\s+)?chinese\b", re.I,
)
_BROKEN_GREP_RE = re.compile(
    r"\\u(?:3[4-9a-fA-F]|4[0-9a-dA-D]|[4-9][0-9a-fA-F]|f[9aA])[0-9a-fA-F]{2}"
    r"|\\x\{[0-9a-fA-F]{3,6}\}|\\p\{(?:Han|Script=Han|CJK)[^}]*\}|\[[^\]]*\\u[0-9a-fA-F]{4}[^\]]*\]"
    r"|\[[\u3400-\u4dbf\u4e00-\u9fff]\s*-\s*[\u3400-\u4dbf\u4e00-\u9fff]\]"
)
_BROKEN_SHELL_BRACKET_RE = re.compile(r"\b(?:e?grep|sed|awk|tr)\b[^\n]*\[[^\]]*\\u[0-9a-fA-F]{4}")
_BROKEN_SHELL_SED_RE = re.compile(
    r"\bsed\b[^\n]*\[[\u3400-\u4dbf\u4e00-\u9fff]\s*-\s*[\u3400-\u4dbf\u4e00-\u9fff]\]"
)
_ORPHAN_PUNCT = frozenset({"，", "、", "：", "；"})


def is_cjk_han_char(ch: str) -> bool:
    cp = ord(ch) if len(ch) == 1 else 0
    return (
        0x3400 <= cp <= 0x4DBF or 0x4E00 <= cp <= 0x9FFF
        or 0xF900 <= cp <= 0xFAFF or 0x20000 <= cp <= 0x2EBEF
    )

def _is_hangul(ch: str) -> bool:
    cp = ord(ch) if len(ch) == 1 else 0
    return (
        0xAC00 <= cp <= 0xD7AF or 0x1100 <= cp <= 0x11FF or 0x3130 <= cp <= 0x318F
        or 0xA960 <= cp <= 0xA97F or 0xD7B0 <= cp <= 0xD7FF
    )

def extract_cjk_han_chars(text: str) -> set[str]:
    return {ch for ch in text if is_cjk_han_char(ch)}

def detect_broken_grep_pattern(pattern: str) -> str | None:
    if pattern and _BROKEN_GREP_RE.search(pattern):
        return "The `grep` tool uses literal fixed-string matching (`rg -F`), not Unicode regexes."
    return None

def detect_broken_shell_cjk_regex(command: str) -> str | None:
    if command and _BROKEN_SHELL_BRACKET_RE.search(command):
        return "Blocked unsafe shell regex `\\uXXXX` inside `[...]`; use `read_file`/`edit_file`."
    if command and _BROKEN_SHELL_SED_RE.search(command):
        return "Blocked unsafe `sed` CJK character-range edit; use `edit_file` or `write_file`."
    return None


@dataclass
class CjkAllowance:
    allow_all: bool = False
    observed_chars: set[str] = field(default_factory=set)

    def absorb_user_text(self, text: str) -> None:
        if not text:
            return
        neg = bool(_NEGATIVE_META_RE.search(text))
        if not neg and (_AFFIRMATIVE_KO_RE.search(text) or _AFFIRMATIVE_EN_RE.search(text)):
            self.allow_all = True
        elif cjk := extract_cjk_han_chars(text):
            if len(cjk) >= 4 and not neg and not any(_is_hangul(c) for c in text):
                self.allow_all = True
            else:
                self.observed_chars.update(cjk)

    def absorb_workspace_text(self, text: str) -> None:
        if text and not self.allow_all:
            self.observed_chars.update(extract_cjk_han_chars(text))

    def find_unallowed_chars(
        self, text: str, *, extra_allowed: set[str] | frozenset[str] = frozenset()
    ) -> list[str]:
        if not text or self.allow_all:
            return []
        allowed = self.observed_chars | set(extra_allowed)
        return [c for c in dict.fromkeys(c for c in text if is_cjk_han_char(c)) if c not in allowed]

    def strip_unallowed_cjk(self, text: str) -> str:
        return text if not text or self.allow_all else CjkStreamSanitizer(self).sanitize(text)


class CjkStreamSanitizer:
    def __init__(self, allowance: CjkAllowance) -> None:
        self._allowance, self._just_stripped, self._pending = allowance, False, ""

    def sanitize(self, chunk: str) -> str:
        if not chunk or self._allowance.allow_all:
            return chunk
        allowed, out = self._allowance.observed_chars, []
        for ch in chunk:
            if is_cjk_han_char(ch) and ch not in allowed:
                self._pending, self._just_stripped = "", True
            elif ch in _ORPHAN_PUNCT:
                if self._just_stripped:
                    self._just_stripped = False
                else:
                    if self._pending:
                        out.append(self._pending)
                    self._pending = ch
            elif ch == "。":
                self._pending, self._just_stripped = "", False
                out.append(".")
            else:
                if self._pending:
                    out.append(self._pending)
                    self._pending = ""
                if not (self._just_stripped and ch == " " and out and out[-1] == " "):
                    out.append(ch)
                self._just_stripped = False
        return "".join(out)
