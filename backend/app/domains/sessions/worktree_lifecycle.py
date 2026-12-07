"""Session Git worktree lifecycle policy (enable, disable, clean/dirty delete)."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from backend.app.domains.sessions import entities as e
from backend.app.domains.sessions.repository import SessionRepository
from backend.app.domains.workspace import GitWorktreeStore, WorktreeMergePreview
from backend.app.shared import errors as err

logger = logging.getLogger(__name__)
WorktreeCleanupPolicy = Literal["keep_if_dirty", "discard"]


@dataclass(frozen=True)
class WorktreeCleanupTarget:
    """Parameters identifying a session's Git worktree eligible for cleanup."""

    worktree_path: Path
    session_id: str
    branch_hint: str | None = None
    source_hint: str | None = None
    base_commit: str | None = None


class SessionWorktreeLifecycle:
    """Coordinate per-session Git worktree toggling and deletion safety checks."""

    def __init__(
        self,
        *,
        repo: SessionRepository,
        worktree_store: GitWorktreeStore,
        default_workspace_path: Path,
        guard_idle: Callable[[str, str], None],
    ) -> None:
        self._repo = repo
        self._worktree_store = worktree_store
        self._default_workspace_path = default_workspace_path
        self._guard_idle = guard_idle

    async def cleanup_worktree(
        self,
        target: WorktreeCleanupTarget,
        *,
        policy: WorktreeCleanupPolicy,
    ) -> None:
        exists = await asyncio.to_thread(target.worktree_path.exists)
        if exists and policy == "keep_if_dirty":
            status = await self._worktree_store.status(target.worktree_path, target.base_commit)
            if status.dirty:
                logger.info(
                    "worktree.kept",
                    extra={
                        "event": "worktree.kept",
                        "session_id": target.session_id,
                        "worktree_path": str(target.worktree_path),
                    },
                )
                return
        if exists or (target.branch_hint and target.source_hint):
            await self._worktree_store.remove(
                target.worktree_path,
                delete_branch=True,
                branch_hint=target.branch_hint,
                source_hint=target.source_hint,
            )

    async def cleanup_default_path(
        self, session_id: str, *, policy: WorktreeCleanupPolicy
    ) -> None:
        with contextlib.suppress(err.PathEscapeError):
            target = WorktreeCleanupTarget(
                worktree_path=self._worktree_store.path_for(session_id),
                session_id=session_id,
            )
            await self.cleanup_worktree(target, policy=policy)

    async def cleanup_for_session(
        self, session: e.Session, *, policy: WorktreeCleanupPolicy
    ) -> None:
        if session.workspace_kind == "worktree":
            target = WorktreeCleanupTarget(
                worktree_path=Path(session.workspace_path),
                session_id=session.id,
                branch_hint=session.worktree_branch,
                source_hint=session.source_workspace_path,
                base_commit=session.worktree_base_commit,
            )
            await self.cleanup_worktree(target, policy=policy)
            return
        await self.cleanup_default_path(session.id, policy=policy)

    async def enable(self, session_id: str) -> e.Session:
        """Convert an empty local session into an isolated Git worktree session."""
        session = await self._repo.get_session(session_id)
        self._guard_idle(session.id, "Cannot change workspace isolation while streaming.")
        if session.pending_interrupt is not None:
            raise err.DomainError("Resolve pending interrupt first.", 409, "INTERRUPT_PENDING")
        if await self._repo.list_messages(session_id):
            raise err.DomainError(
                "대화가 시작된 세션은 Worktree로 전환할 수 없습니다.",
                409,
                "SESSION_NOT_EMPTY",
            )
        if session.workspace_kind == "worktree":
            return session
        worktree_info = await self._worktree_store.create(session.workspace_path, session.id)
        updated = await self._repo.patch_session(
            session,
            workspace_path=worktree_info.path,
            workspace_kind="worktree",
            source_workspace_path=session.workspace_path,
            worktree_branch=worktree_info.branch,
            worktree_base_commit=worktree_info.base_commit,
        )
        assert updated is not None
        logger.info(
            "session.worktree_enabled",
            extra={
                "event": "session.worktree_enabled",
                "session_id": session.id,
                "branch": worktree_info.branch,
            },
        )
        return updated

    async def disable(self, session_id: str) -> e.Session:
        """Revert an empty worktree session back to the local workspace checkout."""
        session = await self._repo.get_session(session_id)
        self._guard_idle(session.id, "Cannot change workspace isolation while streaming.")
        if session.pending_interrupt is not None:
            raise err.DomainError("Resolve pending interrupt first.", 409, "INTERRUPT_PENDING")
        if await self._repo.list_messages(session_id):
            raise err.DomainError(
                "대화가 시작된 세션은 Local 모드로 전환할 수 없습니다.",
                409,
                "SESSION_NOT_EMPTY",
            )
        if session.workspace_kind == "local":
            return session
        source_path = session.source_workspace_path or str(self._default_workspace_path)
        await self._worktree_store.remove(
            session.workspace_path,
            delete_branch=True,
            branch_hint=session.worktree_branch,
            source_hint=session.source_workspace_path,
        )
        updated = await self._repo.patch_session(
            session,
            workspace_path=source_path,
            workspace_kind="local",
            source_workspace_path=None,
            worktree_branch=None,
            worktree_base_commit=None,
        )
        assert updated is not None
        logger.info(
            "session.worktree_disabled",
            extra={"event": "session.worktree_disabled", "session_id": session.id},
        )
        return updated

    async def prepare_delete(
        self, session: e.Session, *, worktree_choice: Literal["keep", "remove"] | None
    ) -> bool:
        """Validate/handle worktree before deleting *session*; return True if worktree is kept."""
        if session.workspace_kind != "worktree":
            return False
        worktree_path = Path(session.workspace_path)
        if not await asyncio.to_thread(worktree_path.exists):
            return False
        status = await self._worktree_store.status(worktree_path, session.worktree_base_commit)
        if status.dirty and worktree_choice is None:
            raise err.DomainError(
                f"Worktree 브랜치('{session.worktree_branch}')에 "
                "병합되지 않은 변경 사항이 있습니다.",
                409,
                "WORKTREE_HAS_CHANGES",
                {
                    "session_id": session.id,
                    "worktree_path": session.workspace_path,
                    "branch": session.worktree_branch or "",
                    "changed_files": status.changed_files,
                    "ahead": status.ahead,
                },
            )
        if worktree_choice == "keep":
            logger.info(
                "worktree.kept",
                extra={
                    "event": "worktree.kept",
                    "session_id": session.id,
                    "worktree_path": session.workspace_path,
                    "branch": session.worktree_branch or "",
                },
            )
            return True
        await self._worktree_store.remove(
            worktree_path,
            delete_branch=True,
            branch_hint=session.worktree_branch,
            source_hint=session.source_workspace_path,
        )
        return False

    def _require_worktree_session(self, session: e.Session) -> tuple[str, str]:
        if session.workspace_kind != "worktree" or not session.source_workspace_path:
            raise err.DomainError(
                "Worktree 세션에서만 병합을 실행할 수 있습니다.",
                400,
                "NOT_A_WORKTREE_SESSION",
            )
        return session.source_workspace_path, session.workspace_path

    async def preview_merge(self, session_id: str) -> WorktreeMergePreview:
        """Inspect uncommitted changes, diff stats, and zero-touch conflicts before merging."""
        session = await self._repo.get_session(session_id)
        source_path, wt_path = self._require_worktree_session(session)
        suggested = (
            session.title.strip()
            if session.title and session.title.strip() and session.title.strip() != "New Session"
            else f"Merge {session.worktree_branch or 'worktree'}"
        )
        return await self._worktree_store.preview_merge(
            source_path,
            wt_path,
            branch=session.worktree_branch,
            suggested_message=suggested,
        )

    async def merge(
        self,
        session_id: str,
        *,
        strategy: Literal["squash", "merge"] = "squash",
        commit_message: str = "",
        cleanup: bool = True,
    ) -> e.WorktreeMergeSessionResult:
        """Commit dirty worktree files, merge into base branch, and optionally return to local."""
        session = await self._repo.get_session(session_id)
        self._guard_idle(session.id, "Cannot merge worktree while streaming.")
        if session.pending_interrupt is not None:
            raise err.DomainError("Resolve pending interrupt first.", 409, "INTERRUPT_PENDING")
        source_path, wt_path = self._require_worktree_session(session)
        default_msg = (
            session.title.strip()
            if session.title and session.title.strip() and session.title.strip() != "New Session"
            else f"Merge {session.worktree_branch or 'worktree'}"
        )
        outcome = await self._worktree_store.commit_and_merge(
            source_path,
            wt_path,
            branch=session.worktree_branch,
            strategy=strategy,
            commit_message=commit_message.strip() or default_msg,
            cleanup=cleanup,
        )
        updated = session
        if cleanup:
            patched = await self._repo.patch_session(
                session,
                workspace_path=source_path,
                workspace_kind="local",
                source_workspace_path=None,
                worktree_branch=None,
                worktree_base_commit=None,
            )
            assert patched is not None
            updated = patched
        logger.info(
            "session.worktree_merged",
            extra={
                "event": "session.worktree_merged",
                "session_id": session.id,
                "target_branch": outcome.target_branch,
                "strategy": strategy,
                "cleaned_up": cleanup,
            },
        )
        return e.WorktreeMergeSessionResult(
            session=updated,
            merged_commit=outcome.merged_commit,
            target_branch=outcome.target_branch,
            strategy=strategy,
            cleaned_up=outcome.cleaned_up,
        )
