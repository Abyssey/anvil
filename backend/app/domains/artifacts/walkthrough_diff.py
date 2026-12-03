"""Pure-stdlib walkthrough chunk planning and validation."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Protocol


class _NamedHunk(Protocol):
    @property
    def name(self) -> str: ...


class _DiffEntry(Protocol):
    @property
    def path(self) -> str: ...

    @property
    def hunks(self) -> Sequence[_NamedHunk]: ...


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


def build_default_walkthrough_plan(
    file_diffs: Sequence[_DiffEntry], *, git_head: str = ""
) -> ParsedWalkthroughPlan:
    """Group changed hunks by top-level directory into walkthrough chunks."""
    grouped: dict[str, list[_DiffEntry]] = defaultdict(list)
    other: list[str] = []
    for f in file_diffs:
        if not f.hunks:
            if f.path not in other:
                other.append(f.path)
        else:
            p = PurePosixPath(f.path).parts
            grouped["/".join(p[:2]) if len(p) > 2 else (p[0] if len(p) > 1 else "root")].append(f)
    chunks: list[ParsedWalkthroughChunk] = []
    for idx, (area, items) in enumerate(grouped.items(), start=1):
        fh = {it.path: list(dict.fromkeys(h.name for h in it.hunks)) for it in items}
        names = list(dict.fromkeys(PurePosixPath(it.path).name for it in items))
        extra = f" (+{len(names) - 3} more)" if len(names) > 3 else ""
        cnt = sum(len(v) for v in fh.values())
        desc = f"Modified {', '.join(names[:3])}{extra} ({cnt} hunk(s))."
        chunks.append(ParsedWalkthroughChunk(f"chunk-{idx}", f"Updates in {area}", desc, fh))
    return ParsedWalkthroughPlan(git_head=git_head, chunks=chunks, other_files=other)


def validate_walkthrough_chunks(
    chunks: Sequence[ParsedWalkthroughChunk], file_diffs: Sequence[_DiffEntry]
) -> list[str]:
    """Validate chunk file paths and hunk names against parsed workspace diffs."""
    avail = {f.path: {h.name for h in f.hunks} for f in file_diffs}
    return [
        f"{c.id}: unknown file '{p}'" if p not in avail else f"{c.id}: unknown hunk '{h}' in '{p}'"
        for c in chunks for p, hs in c.file_hunks.items()
        for h in ([""] if p not in avail else [x for x in hs if x not in avail[p]])
    ]
