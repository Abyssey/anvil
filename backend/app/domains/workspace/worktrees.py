"""Managed Git worktree lifecycle for isolated parallel workspace sessions."""

from __future__ import annotations

import asyncio
import fnmatch
import os
import shutil
import tempfile
from pathlib import Path, PurePosixPath
from typing import Literal

from backend.app.domains.workspace.entities import (
    WorktreeInfo,
    WorktreeMergeOutcome,
    WorktreeMergePreview,
    WorktreeStatus,
)
from backend.app.shared import fs
from backend.app.shared.errors import DomainError, InvalidWorkspaceError, PathEscapeError
from backend.app.shared.git_cli import run_git, run_git_checked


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

    @staticmethod
    async def _git_identity_args(repo: Path) -> list[str]:
        args: list[str] = []
        if not await run_git(repo, "config", "user.name"):
            args.extend(["-c", "user.name=Coding Agent"])
        if not await run_git(repo, "config", "user.email"):
            args.extend(["-c", "user.email=agent@local"])
        return args

    @staticmethod
    def _parse_porcelain_paths(raw: str) -> list[str]:
        paths: list[str] = []
        for line in raw.splitlines():
            if len(line) < 4:
                continue
            item = line[3:].strip()
            if " -> " in item:
                item = item.split(" -> ", 1)[1].strip()
            if item.startswith('"') and item.endswith('"') and len(item) >= 2:
                item = item[1:-1]
            if item:
                paths.append(item)
        return paths

    async def _check_merge_conflicts(
        self,
        source_root: Path,
        wt: Path,
        target_branch: str,
        wt_branch: str,
        *,
        has_uncommitted: bool,
    ) -> tuple[bool, list[str]]:
        merge_head = wt_branch
        if has_uncommitted:
            fd, tmp_idx = tempfile.mkstemp(prefix="wt-preview-idx-")
            os.close(fd)
            Path(tmp_idx).unlink(missing_ok=True)
            try:
                env = {
                    **os.environ,
                    "GIT_INDEX_FILE": tmp_idx,
                    "GIT_AUTHOR_NAME": "Coding Agent",
                    "GIT_AUTHOR_EMAIL": "agent@local",
                    "GIT_COMMITTER_NAME": "Coding Agent",
                    "GIT_COMMITTER_EMAIL": "agent@local",
                }
                rc_rt, _, _ = await run_git_checked(wt, "read-tree", "HEAD", env=env)
                rc_add, _, _ = await run_git_checked(wt, "add", "-A", env=env)
                rc_wt, tree_oid, _ = await run_git_checked(wt, "write-tree", env=env)
                if rc_rt == 0 and rc_add == 0 and rc_wt == 0 and tree_oid:
                    rc_ct, commit_oid, _ = await run_git_checked(
                        wt, "commit-tree", tree_oid, "-p", "HEAD", "-m", "preview", env=env
                    )
                    if rc_ct == 0 and commit_oid:
                        merge_head = commit_oid
            finally:
                Path(tmp_idx).unlink(missing_ok=True)

        rc_mt, mt_out, _ = await run_git_checked(
            source_root,
            "merge-tree",
            "--write-tree",
            "--name-only",
            "--no-messages",
            target_branch,
            merge_head,
            strip_output=False,
        )
        if rc_mt == 0:
            return False, []
        lines = mt_out.splitlines()
        conflicts = sorted({ln.strip() for ln in lines[1:] if ln.strip()})
        return True, conflicts

    async def preview_merge(
        self,
        source: Path | str,
        worktree_path: Path | str,
        *,
        branch: str | None = None,
        suggested_message: str = "",
    ) -> WorktreeMergePreview:
        """Inspect diff stats, dirty state, and zero-touch 3-way merge conflicts."""
        src = Path(source).expanduser().resolve()
        wt = Path(worktree_path).expanduser().resolve()
        if not src.is_dir() or not wt.is_dir():
            raise InvalidWorkspaceError(str(wt if not wt.is_dir() else src))

        top_out = await run_git(src, "rev-parse", "--show-toplevel")
        source_root = Path(top_out).resolve() if top_out else src
        target_branch = await run_git(source_root, "rev-parse", "--abbrev-ref", "HEAD")
        wt_branch = branch or await run_git(wt, "rev-parse", "--abbrev-ref", "HEAD")
        if not wt_branch or wt_branch == "HEAD":
            raise DomainError("Worktree branch could not be resolved.", 400, "WORKTREE_INVALID")

        rc_tgt, tgt_out, _ = await run_git_checked(
            source_root, "status", "--porcelain", strip_output=False
        )
        target_dirty = rc_tgt == 0 and any(ln.strip() for ln in tgt_out.splitlines())

        rc_st, st_out, _ = await run_git_checked(wt, "status", "--porcelain", strip_output=False)
        uncommitted = self._parse_porcelain_paths(st_out) if rc_st == 0 else []

        ahead, behind = 0, 0
        if target_branch and target_branch != "HEAD":
            rc_lr, lr_out, _ = await run_git_checked(
                wt, "rev-list", "--left-right", "--count", f"{target_branch}...HEAD"
            )
            if rc_lr == 0 and len(parts := lr_out.split()) == 2:
                behind = int(parts[0]) if parts[0].isdigit() else 0
                ahead = int(parts[1]) if parts[1].isdigit() else 0

        diff_stat = ""
        if target_branch and target_branch != "HEAD":
            diff_stat = await run_git(wt, "diff", "--stat", target_branch)

        has_changes = bool(uncommitted) or ahead > 0
        has_conflicts, conflict_files = (
            await self._check_merge_conflicts(
                source_root, wt, target_branch, wt_branch, has_uncommitted=bool(uncommitted)
            )
            if has_changes and target_branch and target_branch != "HEAD"
            else (False, [])
        )
        can_merge = (
            has_changes
            and not target_dirty
            and not has_conflicts
            and bool(target_branch)
            and target_branch != "HEAD"
        )
        clean_msg = suggested_message.strip() or f"Merge {wt_branch}"
        return WorktreeMergePreview(
            branch=wt_branch,
            target_branch=target_branch,
            target_path=str(source_root),
            uncommitted_files=uncommitted,
            ahead_commits=ahead,
            behind_commits=behind,
            target_dirty=target_dirty,
            has_conflicts=has_conflicts,
            conflict_files=conflict_files,
            diff_stat=diff_stat,
            can_merge=can_merge,
            suggested_commit_message=clean_msg,
        )

    async def commit_and_merge(
        self,
        source: Path | str,
        worktree_path: Path | str,
        *,
        branch: str | None = None,
        strategy: Literal["squash", "merge"] = "squash",
        commit_message: str,
        cleanup: bool = True,
    ) -> WorktreeMergeOutcome:
        """Auto-commit dirty worktree files, merge into base branch, and optionally clean up."""
        preview = await self.preview_merge(
            source, worktree_path, branch=branch, suggested_message=commit_message
        )
        msg = commit_message.strip() or preview.suggested_commit_message
        if not preview.target_branch or preview.target_branch == "HEAD":
            raise DomainError(
                "원본 저장소가 detached HEAD 상태라 병합할 수 없습니다.",
                409,
                "TARGET_BRANCH_DETACHED",
            )
        if preview.target_dirty:
            raise DomainError(
                "원본 워크스페이스에 커밋되지 않은 변경 사항이 있어 병합할 수 없습니다.",
                409,
                "TARGET_WORKSPACE_DIRTY",
                {"target_path": preview.target_path},
            )
        if not preview.uncommitted_files and preview.ahead_commits == 0:
            raise DomainError("병합할 변경 사항이 없습니다.", 400, "WORKTREE_NOTHING_TO_MERGE")
        if preview.has_conflicts:
            raise DomainError(
                "원본 브랜치와 병합 충돌이 감지되었습니다.",
                409,
                "WORKTREE_MERGE_CONFLICT",
                {"conflict_files": preview.conflict_files},
            )

        wt = Path(worktree_path).expanduser().resolve()
        source_root = Path(preview.target_path).resolve()
        id_args = await self._git_identity_args(source_root)

        if preview.uncommitted_files:
            rc_add, _, err_add = await run_git_checked(wt, "add", "-A")
            if rc_add != 0:
                raise DomainError(
                    f"Worktree 스테이징 실패: {err_add}", 400, "WORKTREE_COMMIT_FAILED"
                )
            rc_cm, _, err_cm = await run_git_checked(wt, *id_args, "commit", "-m", msg)
            if rc_cm != 0:
                raise DomainError(
                    f"Worktree 커밋 실패: {err_cm}", 400, "WORKTREE_COMMIT_FAILED"
                )

        if strategy == "squash":
            rc_m, _, err_m = await run_git_checked(
                source_root, "merge", "--squash", preview.branch
            )
            if rc_m != 0:
                await run_git_checked(source_root, "reset", "--merge")
                raise DomainError(
                    f"Squash 병합 실패: {err_m}", 409, "WORKTREE_MERGE_CONFLICT"
                )
            rc_c, _, err_c = await run_git_checked(source_root, *id_args, "commit", "-m", msg)
            if rc_c != 0:
                await run_git_checked(source_root, "reset", "--merge")
                raise DomainError(f"병합 커밋 실패: {err_c}", 400, "WORKTREE_MERGE_FAILED")
        else:
            rc_m, _, err_m = await run_git_checked(
                source_root, *id_args, "merge", "--no-ff", "-m", msg, preview.branch
            )
            if rc_m != 0:
                await run_git_checked(source_root, "merge", "--abort")
                raise DomainError(f"병합 실패: {err_m}", 409, "WORKTREE_MERGE_CONFLICT")

        merged_commit = await run_git(source_root, "rev-parse", "--short", "HEAD")
        if cleanup:
            await self.remove(
                wt,
                delete_branch=True,
                branch_hint=preview.branch,
                source_hint=source_root,
            )
        return WorktreeMergeOutcome(
            merged_commit=merged_commit,
            target_branch=preview.target_branch,
            cleaned_up=cleanup,
        )
