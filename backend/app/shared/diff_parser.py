"""Pure unified-diff parser (stdlib + unidiff only) shared across domains."""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Literal

from unidiff import PatchSet, UnidiffParseError

DiffStatus = Literal["modified", "added", "deleted", "renamed", "untracked"]
_HUNK_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$")
_UNESC_RE = re.compile(rb'\\([0-7]{3}|[abtnvfr"\\])')
_ESCAPES = {"a": 7, "b": 8, "t": 9, "n": 10, "v": 11, "f": 12, "r": 13, '"': 34, "\\": 92}
_MODES: dict[str, DiffStatus] = {
    "new file mode": "added", "deleted file mode": "deleted", "rename from ": "renamed"
}


@dataclass(frozen=True)
class ParsedHunk:
    path: str
    name: str
    old_start: int
    old_count: int
    new_start: int
    new_count: int
    header: str
    lines: tuple[str, ...]


@dataclass
class ParsedFileDiff:
    path: str
    status: DiffStatus = "modified"
    hunks: list[ParsedHunk] = field(default_factory=list)


def _clean_path(raw: str) -> str:
    s = raw.strip()
    s = s[1:-1] if len(s) >= 2 and s[0] == '"' == s[-1] else s
    b = _UNESC_RE.sub(
        lambda m: bytes([int(m[1], 8) if len(m[1]) == 3 else _ESCAPES[m[1].decode()]]),
        s.encode("utf-8"),
    )
    d = b.decode("utf-8", errors="replace")
    return d[2:] if d.startswith(("a/", "b/")) else d


def _git_target(line: str) -> str | None:
    rest = line[11:].strip()
    if rest.endswith('"'):
        for i in range(len(rest) - 2, -1, -1):
            if rest[i] == '"' and (len(rest[:i]) - len(rest[:i].rstrip("\\"))) % 2 == 0:
                return _clean_path(rest[i:])
    return _clean_path(rest[idx + 1 :]) if (idx := rest.rfind(" b/")) != -1 else None


def _hunk_name(lines: Sequence[str], old_s: int, new_s: int) -> str:
    o, n = old_s, new_s
    for raw in lines:
        if raw.startswith(("+", "-")):
            return f"+{n}" if raw[0] == "+" else f"-{o}"
        if not raw.startswith("\\"):
            o, n = o + 1, n + 1
    return f"+{new_s}"


def _parse_fallback(diff_text: str) -> list[ParsedFileDiff]:
    files: list[ParsedFileDiff] = []
    cur: ParsedFileDiff | None = None
    meta: tuple[int, int, int, int, str] | None = None
    hl: list[str] = []

    def _flush() -> None:
        nonlocal meta, hl
        if cur is not None and meta is not None:
            os_, oc, ns, nc, hdr = meta
            nm = _hunk_name(hl, os_, ns)
            cur.hunks.append(ParsedHunk(cur.path, nm, os_, oc, ns, nc, hdr, tuple(hl)))
        meta, hl = None, []

    for line in diff_text.splitlines():
        if line.startswith("diff --git "):
            _flush()
            if cur := (ParsedFileDiff(path=t) if (t := _git_target(line)) else None):
                files.append(cur)
        elif cur is not None:
            st = next((v for k, v in _MODES.items() if line.startswith(k)), None)
            if meta is None and st is not None:
                cur.status = st
            elif m := _HUNK_RE.match(line):
                _flush()
                meta = (int(m[1]), int(m[2] or 1), int(m[3]), int(m[4] or 1), line)
            elif meta is not None:
                hl.append(line)
    _flush()
    return files


def parse_unified_diff(diff_text: str) -> list[ParsedFileDiff]:
    """Parse git unified diff text into structured file diffs and named hunks."""
    if not diff_text.strip():
        return []
    try:
        files: list[ParsedFileDiff] = []
        for pf in PatchSet(diff_text):
            p = _clean_path(pf.path)
            st: DiffStatus = (
                "added" if pf.is_added_file else "deleted" if pf.is_removed_file
                else "renamed" if pf.is_rename else "modified"
            )
            hunks: list[ParsedHunk] = []
            for h in pf:
                sec = f" {h.section_header}" if h.section_header else ""
                ss, sl, ts, tl = h.source_start, h.source_length, h.target_start, h.target_length
                ls = tuple(f"{ln.line_type}{ln.value.rstrip('\r\n')}" for ln in h)
                hdr = f"@@ -{ss},{sl} +{ts},{tl} @@{sec}"
                hunks.append(ParsedHunk(p, _hunk_name(ls, ss, ts), ss, sl, ts, tl, hdr, ls))
            files.append(ParsedFileDiff(path=p, status=st, hunks=hunks))
        return files
    except UnidiffParseError:
        return _parse_fallback(diff_text)
