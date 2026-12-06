"""Managed Git worktree lifecycle for isolated parallel workspace sessions."""

from __future__ import annotations

import asyncio
import fnmatch
import os
import shutil
from pathlib import Path, PurePosixPath

from backend.app.domains.workspace.entities import WorktreeInfo, WorktreeStatus
from backend.app.shared import fs
from backend.app.shared.errors import DomainError, InvalidWorkspaceError, PathEscapeError
from backend.app.shared.git_cli import run_git_checked


def _parse_worktreeinclude(source_root: Path) -> list[str]:
    cfg = source_root / ".worktreeinclude"
    if not cfg.is_file():
        return []
    patterns: list[str] = []
    for raw in cfg.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip().replace("\\", "/")
        if not line or line.startswith("#"):
            continue
        patterns.append(line.lstrip("/").rstrip("/"))
    return patterns


def _matches_pattern(rel_posix: str, pattern: str) -> bool:
    p_rel = PurePosixPath(rel_posix)
    if p_rel.match(pattern) or fnmatch.fnmatch(rel_posix, pattern):
        return True
    if "/" not in pattern:
        return fnmatch.fnmatch(p_rel.name, pattern)
    return rel_posix.startswith(f"{pattern}/") or fnmatch.fnmatch(rel_posix, f"{pattern}/*")


def _copy_included_untracked(
    source_root: Path, wt_path: Path, tracked_rel: set[str]
) -> None:
    patterns = _parse_worktreeinclude(source_root)
    if not patterns:
        return
    resolved_src = source_root.resolve()
    resolved_wt = wt_path.resolve()
    for dirpath, dirnames, filenames in os.walk(resolved_src, followlinks=False):
        dirnames[:] = [d for d in dirnames if d != ".git"]
        cur = Path(dirpath)
        for fname in filenames:
            src_file = cur / fname
            if src_file.is_symlink():
                continue
            rel = src_file.relative_to(resolved_src).as_posix()
            if rel in tracked_rel:
                continue
            if not any(_matches_pattern(rel, pat) for pat in patterns):
                continue
            try:
                safe_src = fs.resolve_confined(resolved_src, rel, reject_root=True)
                safe_dst = fs.resolve_confined(resolved_wt, rel, reject_root=True)
            except PathEscapeError:
                continue
            if not safe_src.is_file() or safe_dst.exists():
                continue
            safe_dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(safe_src, safe_dst)


class GitWorktreeStore:
    """Create, inspect, and clean up Git worktrees under ``DATA_DIR/worktrees``."""

    def __init__(self, root: Path) -> None:
        self._root = root.expanduser().resolve()

    @property
    def root(self) -> Path:
        return self._root

    def path_for(self, session_id: str) -> Path:
        """Return the managed worktree directory path for *session_id*."""
        return fs.safe_child_dir(self._root, session_id)

    def is_managed(self, workspace_path: Path | str) -> bool:
        """Return True when *workspace_path* sits inside the managed worktrees root."""
        resolved = Path(workspace_path).expanduser().resolve()
        return resolved != self._root and resolved.is_relative_to(self._root)

    async def create(self, source: Path | str, session_id: str) -> WorktreeInfo:
        """Create an isolated worktree branch for *session_id* from *source* HEAD."""
        src = Path(source).expanduser().resolve()
        if not src.is_dir():
            raise InvalidWorkspaceError(str(src))

        rc_top, top_out, _ = await run_git_checked(src, "rev-parse", "--show-toplevel")
        rc_head, head_out, _ = await run_git_checked(src, "rev-parse", "--verify", "HEAD")
        if rc_top != 0 or not top_out or rc_head != 0 or not head_out:
            raise DomainError(
                "Git 저장소이며 최소 1개 이상의 커밋이 있는 프로젝트에서만 "
                "Worktree를 만들 수 있습니다.",
                400,
                "WORKTREE_UNSUPPORTED",
                {"workspace_path": str(src)},
            )

        source_root = Path(top_out).resolve()
        dest = self.path_for(session_id)
        if dest.exists():
            raise DomainError(
                "Worktree directory already exists for this session.",
                409,
                "WORKTREE_EXISTS",
                {"worktree_path": str(dest)},
            )
        branch = f"worktree-{fs.validate_safe_id(session_id)[:8]}"
        await asyncio.to_thread(dest.parent.mkdir, parents=True, exist_ok=True)

        rc_add, _, err_add = await run_git_checked(
            source_root, "worktree", "add", "-b", branch, str(dest), "HEAD"
        )
        if rc_add != 0:
            raise DomainError(
                f"Git worktree 생성 실패: {err_add or 'git worktree add failed'}",
                400,
                "WORKTREE_CREATE_FAILED",
                {"workspace_path": str(source_root), "detail": err_add},
            )

        rc_ls, ls_out, _ = await run_git_checked(
            source_root, "ls-files", "-z", strip_output=False
        )
        tracked = {p for p in ls_out.split("\x00") if p} if rc_ls == 0 else set()
        await asyncio.to_thread(_copy_included_untracked, source_root, dest, tracked)
        return WorktreeInfo(path=str(dest), branch=branch, base_commit=head_out)

    async def status(
        self, worktree_path: Path | str, base_commit: str | None = None
    ) -> WorktreeStatus:
        """Report uncommitted changes and new commits ahead of *base_commit*."""
        wt = Path(worktree_path).expanduser().resolve()
        if not wt.is_dir():
            return WorktreeStatus()

        rc_st, st_out, _ = await run_git_checked(wt, "status", "--porcelain", strip_output=False)
        changed = len([ln for ln in st_out.splitlines() if ln.strip()]) if rc_st == 0 else 0
        ahead = 0
        if base_commit and (base := base_commit.strip()):
            rc_ah, ah_out, _ = await run_git_checked(wt, "rev-list", "--count", f"{base}..HEAD")
            if rc_ah == 0 and ah_out.isdigit():
                ahead = int(ah_out)
        else:
            rc_br, cur_br, _ = await run_git_checked(wt, "rev-parse", "--abbrev-ref", "HEAD")
            rc_rf, refs_out, _ = await run_git_checked(
                wt, "for-each-ref", "--format=%(refname)", "refs/heads/"
            )
            if rc_br == 0 and rc_rf == 0:
                others = [
                    r.strip() for r in refs_out.splitlines()
                    if r.strip() and r.strip() != f"refs/heads/{cur_br}"
                ]
                if others:
                    rc_c, c_out, _ = await run_git_checked(
                        wt, "rev-list", "--count", "HEAD", "--not", *others
                    )
                    if rc_c == 0 and c_out.isdigit():
                        ahead = int(c_out)
        return WorktreeStatus(dirty=(changed > 0 or ahead > 0), changed_files=changed, ahead=ahead)

    async def remove(
        self,
        worktree_path: Path | str,
        *,
        delete_branch: bool = True,
        branch_hint: str | None = None,
        source_hint: Path | str | None = None,
    ) -> None:
        """Remove the worktree checkout and optionally delete its ``worktree-*`` branch."""
        wt = Path(worktree_path).expanduser().resolve()
        branch = branch_hint
        source_root = Path(source_hint).expanduser().resolve() if source_hint else None

        if wt.is_dir():
            rc_br, br_out, _ = await run_git_checked(wt, "rev-parse", "--abbrev-ref", "HEAD")
            if rc_br == 0 and br_out and br_out != "HEAD":
                branch = br_out
            rc_cm, cm_out, _ = await run_git_checked(wt, "rev-parse", "--git-common-dir")
            if rc_cm == 0 and cm_out:
                common = (wt / cm_out).resolve()
                source_root = common.parent if common.name == ".git" else common

        if source_root is not None and source_root.is_dir():
            rc_rm, _, _ = await run_git_checked(
                source_root, "worktree", "remove", "--force", str(wt)
            )
            if rc_rm != 0 or wt.exists():
                if wt.exists():
                    await asyncio.to_thread(shutil.rmtree, wt, ignore_errors=True)
                await run_git_checked(source_root, "worktree", "prune")
            if delete_branch and branch and branch.startswith("worktree-"):
                await run_git_checked(source_root, "branch", "-D", branch)
        elif wt.exists():
            await asyncio.to_thread(shutil.rmtree, wt, ignore_errors=True)
