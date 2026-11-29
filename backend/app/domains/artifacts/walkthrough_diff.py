"""Unified git diff parser (backed by `unidiff`) and walkthrough hunk planner."""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import PurePosixPath
from typing import Literal

from unidiff import PatchSet, UnidiffParseError

DiffStatus = Literal["modified", "added", "deleted", "renamed", "untracked"]

_HUNK_HEADER_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$")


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


@dataclass(frozen=True)
class ParsedWalkthroughChunk:
    id: str
    title: str
    explanation: str
    file_hunks: dict[str, list[str]]


@dataclass(frozen=True)
class ParsedWalkthroughPlan:
    git_head: str
    chunks: list[ParsedWalkthroughChunk]
    other_files: list[str]


def _decode_c_quoted(raw: str) -> str:
    """Decode Git C-quoted filenames (including octal UTF-8 byte escapes like \\355\\225\\234)."""
    s = raw.strip()
    if len(s) >= 2 and s[0] == '"' and s[-1] == '"':
        s = s[1:-1]
    out = bytearray()
    i = 0
    n = len(s)
    escapes = {"a": 7, "b": 8, "t": 9, "n": 10, "v": 11, "f": 12, "r": 13, '"': 34, "\\": 92}
    while i < n:
        ch = s[i]
        if ch == "\\" and i + 1 < n:
            nxt = s[i + 1]
            if i + 3 < n and all(c in "01234567" for c in s[i + 1 : i + 4]):
                out.append(int(s[i + 1 : i + 4], 8))
                i += 4
                continue
            if nxt in escapes:
                out.append(escapes[nxt])
                i += 2
                continue
        out.extend(ch.encode("utf-8"))
        i += 1
    return out.decode("utf-8", errors="replace")


def _clean_git_diff_path(raw_path: str) -> str:
    decoded = _decode_c_quoted(raw_path)
    if decoded.startswith(("a/", "b/")):
        return decoded[2:]
    return decoded


def _parse_diff_git_target(header_line: str) -> str | None:
    if not header_line.startswith("diff --git "):
        return None
    rest = header_line[len("diff --git ") :].strip()
    if rest.endswith('"'):
        # Extract trailing quoted "b/..." token
        i = len(rest) - 2
        while i >= 0:
            if rest[i] == '"':
                bs = 0
                j = i - 1
                while j >= 0 and rest[j] == "\\":
                    bs += 1
                    j -= 1
                if bs % 2 == 0:
                    return _clean_git_diff_path(rest[i:])
            i -= 1
    b_split = rest.rfind(" b/")
    if b_split != -1:
        return _clean_git_diff_path(rest[b_split + 1 :])
    return None


def _compute_hunk_name(
    lines: Sequence[str],
    *,
    old_start: int,
    new_start: int,
) -> str:
    old_line = old_start
    new_line = new_start
    for raw in lines:
        if raw.startswith("+"):
            return f"+{new_line}"
        if raw.startswith("-"):
            return f"-{old_line}"
        if raw.startswith("\\"):
            continue
        old_line += 1
        new_line += 1
    return f"+{new_start}"


def _parse_with_unidiff(diff_text: str) -> list[ParsedFileDiff]:
    patch_set = PatchSet(diff_text)
    files: list[ParsedFileDiff] = []
    for pf in patch_set:
        clean_path = _clean_git_diff_path(pf.path)
        status: DiffStatus = "modified"
        if pf.is_added_file:
            status = "added"
        elif pf.is_removed_file:
            status = "deleted"
        elif pf.is_rename:
            status = "renamed"

        hunks: list[ParsedHunk] = []
        for hunk in pf:
            hunk_name = f"+{hunk.target_start}"
            for line in hunk:
                if line.is_added and line.target_line_no is not None:
                    hunk_name = f"+{line.target_line_no}"
                    break
                if line.is_removed and line.source_line_no is not None:
                    hunk_name = f"-{line.source_line_no}"
                    break

            sec = f" {hunk.section_header}" if hunk.section_header else ""
            header = (
                f"@@ -{hunk.source_start},{hunk.source_length} "
                f"+{hunk.target_start},{hunk.target_length} @@{sec}"
            )
            raw_lines = tuple(f"{line.line_type}{line.value.rstrip('\r\n')}" for line in hunk)
            hunks.append(
                ParsedHunk(
                    path=clean_path,
                    name=hunk_name,
                    old_start=hunk.source_start,
                    old_count=hunk.source_length,
                    new_start=hunk.target_start,
                    new_count=hunk.target_length,
                    header=header,
                    lines=raw_lines,
                )
            )
        files.append(ParsedFileDiff(path=clean_path, status=status, hunks=hunks))
    return files


def _parse_lenient_fallback(diff_text: str) -> list[ParsedFileDiff]:
    files: list[ParsedFileDiff] = []
    current_file: ParsedFileDiff | None = None
    current_hunk_meta: tuple[int, int, int, int, str] | None = None
    current_hunk_lines: list[str] = []

    def _flush_hunk() -> None:
        nonlocal current_hunk_meta, current_hunk_lines
        if current_file is None or current_hunk_meta is None:
            return
        old_start, old_count, new_start, new_count, header = current_hunk_meta
        name = _compute_hunk_name(
            current_hunk_lines,
            old_start=old_start,
            new_start=new_start,
        )
        current_file.hunks.append(
            ParsedHunk(
                path=current_file.path,
                name=name,
                old_start=old_start,
                old_count=old_count,
                new_start=new_start,
                new_count=new_count,
                header=header,
                lines=tuple(current_hunk_lines),
            )
        )
        current_hunk_meta = None
        current_hunk_lines = []

    for line in diff_text.splitlines():
        if line.startswith("diff --git "):
            _flush_hunk()
            target_path = _parse_diff_git_target(line)
            current_file = ParsedFileDiff(path=target_path) if target_path else None
            if current_file is not None:
                files.append(current_file)
            continue

        if current_file is None:
            continue

        if current_hunk_meta is None and line.startswith("new file mode"):
            current_file.status = "added"
        elif current_hunk_meta is None and line.startswith("deleted file mode"):
            current_file.status = "deleted"
        elif current_hunk_meta is None and line.startswith("rename from "):
            current_file.status = "renamed"
        elif hunk_match := _HUNK_HEADER_RE.match(line):
            _flush_hunk()
            old_start = int(hunk_match.group(1))
            old_count = int(hunk_match.group(2) or "1")
            new_start = int(hunk_match.group(3))
            new_count = int(hunk_match.group(4) or "1")
            current_hunk_meta = (old_start, old_count, new_start, new_count, line)
            current_hunk_lines = []
        elif current_hunk_meta is not None:
            current_hunk_lines.append(line)

    _flush_hunk()
    return files


def parse_unified_diff(diff_text: str) -> list[ParsedFileDiff]:
    """Parse git unified diff output via `unidiff.PatchSet` with lenient fallback."""
    if not diff_text.strip():
        return []
    try:
        return _parse_with_unidiff(diff_text)
    except UnidiffParseError:
        return _parse_lenient_fallback(diff_text)


def build_default_walkthrough_plan(
    file_diffs: Sequence[ParsedFileDiff],
    *,
    git_head: str = "",
) -> ParsedWalkthroughPlan:
    """Group changed files by top-level area into ordered walkthrough review chunks."""
    grouped: dict[str, list[ParsedFileDiff]] = defaultdict(list)
    other_files: list[str] = []

    for fdiff in file_diffs:
        if not fdiff.hunks:
            if fdiff.path not in other_files:
                other_files.append(fdiff.path)
            continue
        parts = PurePosixPath(fdiff.path).parts
        area = "/".join(parts[:2]) if len(parts) > 2 else (parts[0] if len(parts) > 1 else "root")
        grouped[area].append(fdiff)

    chunks: list[ParsedWalkthroughChunk] = []
    for idx, (area, items) in enumerate(grouped.items(), start=1):
        file_hunks: dict[str, list[str]] = defaultdict(list)
        unique_names: list[str] = []
        for item in items:
            bname = PurePosixPath(item.path).name
            if bname not in unique_names:
                unique_names.append(bname)
            for h in item.hunks:
                if h.name not in file_hunks[item.path]:
                    file_hunks[item.path].append(h.name)
        file_names = ", ".join(unique_names[:3])
        extra = f" (+{len(unique_names) - 3} more)" if len(unique_names) > 3 else ""
        hunk_total = sum(len(v) for v in file_hunks.values())
        chunks.append(
            ParsedWalkthroughChunk(
                id=f"chunk-{idx}",
                title=f"Updates in {area}",
                explanation=f"Modified {file_names}{extra} ({hunk_total} hunk(s)).",
                file_hunks=dict(file_hunks),
            )
        )

    return ParsedWalkthroughPlan(git_head=git_head, chunks=chunks, other_files=other_files)


def validate_walkthrough_chunks(
    chunks: Sequence[ParsedWalkthroughChunk],
    file_diffs: Sequence[ParsedFileDiff],
) -> list[str]:
    """Validate that every referenced (path, hunk) pair exists in parsed diffs."""
    available: dict[str, set[str]] = defaultdict(set)
    for fdiff in file_diffs:
        available[fdiff.path].update(h.name for h in fdiff.hunks)
    errors: list[str] = []
    for chunk in chunks:
        for path, hunks in chunk.file_hunks.items():
            if path not in available:
                errors.append(f"{chunk.id}: unknown file '{path}'")
                continue
            for hunk_name in hunks:
                if hunk_name not in available[path]:
                    errors.append(f"{chunk.id}: unknown hunk '{hunk_name}' in '{path}'")
    return errors
