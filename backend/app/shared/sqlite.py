"""Shared async SQLite connection engine and schema initializer."""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path

import aiosqlite

from backend.app.shared.config import normalize_sqlite_journal_mode

_PROJ_COLS = "(id,name,path,is_pinned,created_at,updated_at)"
_DDL = (
    "CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, "
    "path TEXT NOT NULL UNIQUE, is_pinned INTEGER NOT NULL DEFAULT 0, "
    "created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, "
    "project_id TEXT REFERENCES projects(id) ON DELETE CASCADE, title TEXT NOT NULL, "
    "workspace_path TEXT NOT NULL, workspace_kind TEXT NOT NULL DEFAULT 'local', "
    "source_workspace_path TEXT, worktree_branch TEXT, worktree_base_commit TEXT, "
    "mode TEXT NOT NULL, status TEXT NOT NULL, is_pinned INTEGER NOT NULL DEFAULT 0, "
    "pending_interrupt_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, "
    "session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, role TEXT NOT NULL, "
    "content TEXT NOT NULL, thinking TEXT NOT NULL DEFAULT '', "
    "tool_calls_json TEXT NOT NULL DEFAULT '[]', "
    "metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL)",
)


class SQLiteDatabase:
    """Serialized async SQLite engine owning connection lifecycle and DDL."""

    def __init__(
        self, db_path: Path, *, journal_mode: str = "WAL", busy_timeout_ms: int = 15_000
    ) -> None:
        self._db_path = db_path
        self._journal_mode = normalize_sqlite_journal_mode(journal_mode)
        self._busy_ms = max(1_000, busy_timeout_ms)
        self._sync = "FULL" if self._journal_mode == "DELETE" else "NORMAL"
        self._conn: aiosqlite.Connection | None = None
        self._read_conn: aiosqlite.Connection | None = None
        self._lock: asyncio.Lock = asyncio.Lock()
        self._read_lock: asyncio.Lock = asyncio.Lock()

    @property
    def lock(self) -> asyncio.Lock:
        """Shared asyncio lock serializing SQLite writes across the checkpointer."""
        return self._lock

    async def _raw_open(self, *, read_only: bool = False) -> aiosqlite.Connection:
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        db = await aiosqlite.connect(self._db_path, timeout=max(5.0, self._busy_ms / 1000))
        db.row_factory = aiosqlite.Row
        pragmas = (
            ("query_only=ON", f"busy_timeout={self._busy_ms}")
            if read_only
            else ("foreign_keys=ON", f"busy_timeout={self._busy_ms}", f"synchronous={self._sync}")
        )
        for p in pragmas:
            await db.execute(f"PRAGMA {p};")
        return db

    async def open(self) -> None:
        """Open persistent write and WAL read-only connections if not already opened."""
        if self._conn is None:
            self._conn = await self._raw_open()
        if self._journal_mode == "WAL" and self._read_conn is None:
            self._read_conn = await self._raw_open(read_only=True)

    async def close(self) -> None:
        """Close persistent connections cleanly."""
        if self._read_conn is not None:
            rconn, self._read_conn = self._read_conn, None
            await rconn.close()
        if self._conn is not None:
            conn, self._conn = self._conn, None
            await conn.close()

    @asynccontextmanager
    async def connect(self) -> AsyncIterator[aiosqlite.Connection]:
        """Yield an exclusive connection locked against concurrent writers."""
        if self._conn is not None:
            async with self._lock:
                yield self._conn
            return
        db = await self._raw_open()
        try:
            yield db
        finally:
            await db.close()

    @asynccontextmanager
    async def read_connect(self) -> AsyncIterator[aiosqlite.Connection]:
        """Yield a non-blocking read-only connection in WAL mode, else fall back to connect()."""
        if self._read_conn is not None:
            async with self._read_lock:
                yield self._read_conn
            return
        async with self.connect() as db:
            yield db

    async def fetch_one(
        self, sql: str, params: tuple[object, ...] = ()
    ) -> aiosqlite.Row | None:
        """Execute a read query and return at most one row."""
        async with self.read_connect() as db, db.execute(sql, params) as cur:
            return await cur.fetchone()

    async def fetch_all(
        self, sql: str, params: tuple[object, ...] = ()
    ) -> list[aiosqlite.Row]:
        """Execute a read query and return all matching rows."""
        async with self.read_connect() as db, db.execute(sql, params) as cur:
            return list(await cur.fetchall())

    async def execute(self, sql: str, params: tuple[object, ...] = ()) -> int:
        """Execute a mutating SQL statement and commit immediately."""
        async with self.connect() as db:
            async with db.execute(sql, params) as cur:
                rowcount = cur.rowcount
            await db.commit()
            return rowcount

    async def initialize(self) -> None:
        """Apply PRAGMAs, DDL, column migrations, orphan backfill, and indexes."""
        async with self.connect() as db:
            await db.execute("PRAGMA auto_vacuum=INCREMENTAL;")
            for sql in ("PRAGMA journal_mode;", f"PRAGMA journal_mode={self._journal_mode};"):
                async with db.execute(sql) as cur:
                    mode = str(r[0]).upper() if (r := await cur.fetchone()) and r[0] else ""
                if mode == self._journal_mode:
                    break
            else:
                raise RuntimeError(f"Failed journal_mode='{self._journal_mode}' (got '{mode}').")
            for ddl in _DDL:
                await db.execute(ddl)
            for tbl, col, col_def in (
                ("sessions", "project_id", "project_id TEXT"),
                ("sessions", "workspace_kind", "workspace_kind TEXT NOT NULL DEFAULT 'local'"),
                ("sessions", "source_workspace_path", "source_workspace_path TEXT"),
                ("sessions", "worktree_branch", "worktree_branch TEXT"),
                ("sessions", "worktree_base_commit", "worktree_base_commit TEXT"),
                ("projects", "is_pinned", "is_pinned INTEGER NOT NULL DEFAULT 0"),
                ("sessions", "is_pinned", "is_pinned INTEGER NOT NULL DEFAULT 0"),
                ("messages", "metadata_json", "metadata_json TEXT NOT NULL DEFAULT '{}'"),
            ):
                async with db.execute(f"PRAGMA table_info({tbl})") as cur:
                    if col not in {r["name"] for r in await cur.fetchall()}:
                        await db.execute(f"ALTER TABLE {tbl} ADD COLUMN {col_def}")
            orphan_q = "SELECT DISTINCT workspace_path FROM sessions WHERE project_id IS NULL"
            async with db.execute(orphan_q) as c:
                orphans = [str(r["workspace_path"]) for r in await c.fetchall()]
            now_iso = datetime.now(UTC).isoformat()
            for rp in orphans:
                async with db.execute("SELECT id FROM projects WHERE path = ?", (rp,)) as pc:
                    ex = await pc.fetchone()
                pid = str(ex["id"]) if ex else uuid.uuid4().hex[:12]
                if not ex:
                    vals = (pid, Path(rp).name or rp, rp, 0, now_iso, now_iso)
                    sql = f"INSERT INTO projects {_PROJ_COLS} VALUES (?,?,?,?,?,?)"
                    await db.execute(sql, vals)
                q = "UPDATE sessions SET project_id=? WHERE project_id IS NULL AND workspace_path=?"
                await db.execute(q, (pid, rp))
            for idx in (
                "idx_messages_session_id ON messages(session_id)",
                "idx_sessions_project_updated ON sessions(project_id, updated_at DESC)",
            ):
                await db.execute(f"CREATE INDEX IF NOT EXISTS {idx};")
            await db.commit()
