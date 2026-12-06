"""Per-workspace async write lease registry shared across active session runs."""

from __future__ import annotations

import asyncio
from pathlib import Path


def _norm_ws(workspace_path: Path | str) -> Path:
    return Path(workspace_path).expanduser().resolve()


class WorkspaceLeaseRegistry:
    """Coordinate exclusive per-workspace write leases across concurrent sessions."""

    def __init__(self) -> None:
        self._owners: dict[Path, str] = {}
        self._cond = asyncio.Condition()

    def owner(self, workspace_path: Path | str) -> str | None:
        """Return the session ID currently holding the write lease, if any."""
        return self._owners.get(_norm_ws(workspace_path))

    def try_acquire(self, workspace_path: Path | str, session_id: str) -> str | None:
        """Acquire the write lease non-blockingly; return blocking session ID on conflict."""
        key = _norm_ws(workspace_path)
        cur = self._owners.get(key)
        if cur is not None and cur != session_id:
            return cur
        self._owners[key] = session_id
        return None

    async def acquire(
        self, workspace_path: Path | str, session_id: str, *, timeout_s: float
    ) -> str | None:
        """Acquire the write lease, waiting up to *timeout_s* for an active owner to finish."""
        key = _norm_ws(workspace_path)
        async with self._cond:
            cur = self._owners.get(key)
            if cur is None or cur == session_id:
                self._owners[key] = session_id
                return None
            if timeout_s <= 0:
                return cur
            try:
                await asyncio.wait_for(
                    self._cond.wait_for(lambda: self._owners.get(key) in (None, session_id)),
                    timeout=timeout_s,
                )
            except TimeoutError:
                cur_after = self._owners.get(key)
                if cur_after is None or cur_after == session_id:
                    self._owners[key] = session_id
                    return None
                return cur_after
            self._owners[key] = session_id
            return None

    async def release_session(self, session_id: str) -> None:
        """Release all workspace write leases held by *session_id* and wake waiters."""
        async with self._cond:
            held = [ws for ws, owner in self._owners.items() if owner == session_id]
            for ws in held:
                del self._owners[ws]
            if held:
                self._cond.notify_all()
