"""Per-run Git baseline and post-turn change evidence tracker."""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from pathlib import Path

from backend.app.shared.git_cli import run_git

logger = logging.getLogger(__name__)
_SPECS = (("1 ", 8), ("2 ", 9), ("u ", 10))


@dataclass(frozen=True)
class GitSnapshot:
    is_git_repo: bool
    branch: str = ""
    head: str = ""
    dirty_entries: tuple[str, ...] = ()


@dataclass
class GitEvidenceTracker:
    """Track Git HEAD and dirty file deltas before and after agent runs."""

    workspace_path: Path
    baseline: GitSnapshot | None = None
    latest: GitSnapshot | None = None
    _changed_files: list[str] = field(default_factory=list)
    _dirty: bool = False

    @property
    def has_changes(self) -> bool:
        if self.latest is None or not self.latest.is_git_repo:
            return False
        if self.baseline is None:
            return bool(self.latest.dirty_entries)
        return (self.latest.head, self.latest.dirty_entries) != (
            self.baseline.head, self.baseline.dirty_entries
        )

    @property
    def changed_files(self) -> list[str]:
        return list(self._changed_files)

    async def capture_baseline(self) -> GitSnapshot:
        self.baseline = snap = await self.refresh()
        return snap

    def mark_dirty(self) -> None:
        self._dirty = True

    async def refresh_if_dirty(self) -> GitSnapshot | None:
        if not self._dirty:
            return self.latest
        return await self.refresh()

    async def refresh(self) -> GitSnapshot:
        self.latest = snap = await self._probe()
        self._changed_files = [e[3:].strip() for e in snap.dirty_entries if len(e) >= 4]
        self._dirty = False
        return snap

    async def _probe(self) -> GitSnapshot:
        raw = await run_git(
            self.workspace_path, "status", "--porcelain=v2", "--branch", "-z", strip_output=False
        )
        if not raw:
            return GitSnapshot(is_git_repo=False)
        branch, head, entries, tokens, idx = "", "", [], raw.split("\0"), 0
        while idx < len(tokens):
            tok, idx = tokens[idx], idx + 1
            if tok.startswith("# branch.oid "):
                head = "" if (oid := tok[13:].strip()) == "(initial)" else oid
            elif tok.startswith("# branch.head "):
                branch = "HEAD" if (bn := tok[14:].strip()) == "(detached)" else bn
            elif tok.startswith("? "):
                entries.append(f"?? {tok[2:]}")
            else:
                for pfx, n in _SPECS:
                    if tok.startswith(pfx):
                        if len(parts := tok.split(" ", n)) == n + 1:
                            entries.append(f"{parts[1][:2].ljust(2)} {parts[n]}")
                        idx += int(pfx == "2 " and idx < len(tokens))
                        break
        return GitSnapshot(True, branch=branch, head=head, dirty_entries=tuple(entries))
