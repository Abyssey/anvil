from __future__ import annotations

import asyncio
import contextlib
import json
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from enum import StrEnum
from pathlib import Path

import aiosqlite

from backend.app.domains.sessions import entities as e
from backend.app.shared.config import normalize_sqlite_journal_mode
from backend.app.shared.errors import DomainError, ProjectNotFoundError, SessionNotFoundError

_STAMPS = frozenset({"passed", "failed", "none", "not_needed"})
_PROJ_COLS = "(id,name,path,created_at,updated_at)"
_SESS_COLS = (
    "(id,project_id,title,workspace_path,mode,status,pending_interrupt_json,created_at,updated_at)"
)
_MSG_COLS = "(id,session_id,role,content,thinking,tool_calls_json,metadata_json,created_at)"
_DDL = (
    "CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, "
    "path TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, "
    "project_id TEXT REFERENCES projects(id) ON DELETE CASCADE, title TEXT NOT NULL, "
    "workspace_path TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL, "
    "pending_interrupt_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, "
    "session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, role TEXT NOT NULL, "
    "content TEXT NOT NULL, thinking TEXT NOT NULL DEFAULT '', "
    "tool_calls_json TEXT NOT NULL DEFAULT '[]', "
    "metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL)",
)
_Proj = e.Project.model_validate

class SQLiteSessionRepository:
    def __init__(
        self, db_path: Path, *, journal_mode: str = "WAL", busy_timeout_ms: int = 15_000
    ) -> None:
        self._db_path = db_path
        self._journal_mode = normalize_sqlite_journal_mode(journal_mode)
        self._busy_ms = max(1_000, busy_timeout_ms)
        self._sync = "FULL" if self._journal_mode == "DELETE" else "NORMAL"
        self._conn: aiosqlite.Connection | None = None
        self._lock: asyncio.Lock | None = None
    async def _raw_open(self) -> aiosqlite.Connection:
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        db = await aiosqlite.connect(self._db_path, timeout=max(5.0, self._busy_ms / 1000))
        db.row_factory = aiosqlite.Row
        for p in ("foreign_keys=ON", f"busy_timeout={self._busy_ms}", f"synchronous={self._sync}"):
            await db.execute(f"PRAGMA {p};")
        return db
    async def open(self) -> None:
        if self._conn is None:
            self._conn, self._lock = await self._raw_open(), asyncio.Lock()
    @asynccontextmanager
    async def _connect(self) -> AsyncIterator[aiosqlite.Connection]:
        if self._conn is not None and self._lock is not None:
            async with self._lock:
                yield self._conn
            return
        db = await self._raw_open()
        try:
            yield db
        finally:
            await db.close()
    async def close(self) -> None:
        if self._conn is not None:
            conn, self._conn, self._lock = self._conn, None, None
            await conn.close()
    async def _one(self, sql: str, params: tuple[object, ...] = ()) -> aiosqlite.Row | None:
        async with self._connect() as db, db.execute(sql, params) as cur:
            return await cur.fetchone()
    async def _all(self, sql: str, params: tuple[object, ...] = ()) -> list[aiosqlite.Row]:
        async with self._connect() as db, db.execute(sql, params) as cur:
            return list(await cur.fetchall())
    async def _exec(self, sql: str, params: tuple[object, ...] = ()) -> int:
        async with self._connect() as db:
            cur = await db.execute(sql, params)
            await db.commit()
            return cur.rowcount
    @staticmethod
    async def _ensure_session(db: aiosqlite.Connection, sid: str) -> None:
        async with db.execute("SELECT 1 FROM sessions WHERE id = ?", (sid,)) as cur:
            if await cur.fetchone() is None:
                raise SessionNotFoundError(sid)
    async def _anchor_rowid(self, db: aiosqlite.Connection, sid: str, mid: str) -> int | None:
        await self._ensure_session(db, sid)
        q = "SELECT rowid FROM messages WHERE session_id=? AND id=?"
        async with db.execute(q, (sid, mid)) as c:
            return int(r["rowid"]) if (r := await c.fetchone()) else None
    async def initialize(self) -> None:
        async with self._connect() as db:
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
                    vals = (pid, Path(rp).name or rp, rp, now_iso, now_iso)
                    await db.execute(f"INSERT INTO projects {_PROJ_COLS} VALUES (?,?,?,?,?)", vals)
                q = "UPDATE sessions SET project_id=? WHERE project_id IS NULL AND workspace_path=?"
                await db.execute(q, (pid, rp))
            for idx in (
                "idx_messages_session_id ON messages(session_id)",
                "idx_sessions_project_updated ON sessions(project_id, updated_at DESC)",
            ):
                await db.execute(f"CREATE INDEX IF NOT EXISTS {idx};")
            await db.commit()
    async def list_projects(self) -> list[e.Project]:
        rows = await self._all("SELECT * FROM projects ORDER BY updated_at DESC")
        return [_Proj(dict(r)) for r in rows]
    async def get_project(self, project_id: str) -> e.Project:
        if (r := await self._one("SELECT * FROM projects WHERE id = ?", (project_id,))) is None:
            raise ProjectNotFoundError(project_id)
        return _Proj(dict(r))
    async def get_project_by_path(self, path: str) -> e.Project | None:
        r = await self._one("SELECT * FROM projects WHERE path = ?", (path,))
        return _Proj(dict(r)) if r else None
    async def create_project(self, p: e.Project) -> e.Project:
        vals = (p.id, p.name, p.path, p.created_at.isoformat(), p.updated_at.isoformat())
        await self._exec(f"INSERT INTO projects {_PROJ_COLS} VALUES (?,?,?,?,?)", vals)
        return p
    async def delete_project(self, project_id: str) -> list[str]:
        async with self._connect() as db:
            async with db.execute("SELECT id FROM sessions WHERE project_id=?", (project_id,)) as c:
                sids = [str(r["id"]) for r in await c.fetchall()]
            await db.execute("DELETE FROM sessions WHERE project_id=?", (project_id,))
            if (await db.execute("DELETE FROM projects WHERE id=?", (project_id,))).rowcount == 0:
                raise ProjectNotFoundError(project_id)
            await db.commit()
        return sids
    async def list_sessions(self) -> list[e.Session]:
        rows = await self._all("SELECT * FROM sessions ORDER BY updated_at DESC")
        return [self._to_session(r) for r in rows]
    async def create_session(self, s: e.Session) -> e.Session:
        p = s.pending_interrupt.model_dump_json() if s.pending_interrupt else None
        vals = (
            s.id, s.project_id, s.title, s.workspace_path, s.mode.value,
            s.status.value, p, s.created_at.isoformat(), s.updated_at.isoformat(),
        )
        await self._exec(f"INSERT INTO sessions {_SESS_COLS} VALUES (?,?,?,?,?,?,?,?,?)", vals)
        return s
    async def get_session(self, session_id: str) -> e.Session:
        if (r := await self._one("SELECT * FROM sessions WHERE id = ?", (session_id,))) is None:
            raise SessionNotFoundError(session_id)
        return self._to_session(r)
    async def patch_session(self, target: e.Session | str, **fields: object) -> e.Session | None:
        sid = target.id if isinstance(target, e.Session) else target
        now = datetime.now(UTC)
        db_cols: dict[str, object] = {"updated_at": now.isoformat()}
        for k, v in fields.items():
            if k == "pending_interrupt":
                db_cols["pending_interrupt_json"] = (
                    v.model_dump_json() if isinstance(v, e.PendingInterrupt) else None
                )
            else:
                db_cols[k] = v.value if isinstance(v, StrEnum) else v
        sets = ", ".join(f"{col}=?" for col in db_cols)
        rc = await self._exec(f"UPDATE sessions SET {sets} WHERE id=?", (*db_cols.values(), sid))
        if isinstance(target, e.Session):
            if rc == 0:
                raise SessionNotFoundError(sid)
            return target.model_copy(update={**fields, "updated_at": now})
        return None
    async def delete_session(self, session_id: str) -> None:
        if await self._exec("DELETE FROM sessions WHERE id = ?", (session_id,)) == 0:
            raise SessionNotFoundError(session_id)
    async def append_message(self, m: e.ChatMessage) -> e.ChatMessage:
        tools = json.dumps([tc.model_dump(mode="json") for tc in m.tool_calls])
        tr = m.trace.model_dump(mode="json") if m.trace else None
        pairs = (
            ("checkpoint_id", m.checkpoint_id), ("changed_files", list(m.changed_files) or None),
            ("verification_stamp", m.verification_stamp), ("trace", tr),
        )
        meta = json.dumps({k: v for k, v in pairs if v is not None}, ensure_ascii=False)
        ts = m.created_at.isoformat()
        vals = (m.id, m.session_id, m.role, m.content, m.thinking, tools, meta, ts)
        await self._exec(f"INSERT INTO messages {_MSG_COLS} VALUES (?,?,?,?,?,?,?,?)", vals)
        return m
    async def list_messages(self, session_id: str) -> list[e.ChatMessage]:
        async with self._connect() as db:
            await self._ensure_session(db, session_id)
            sql = "SELECT * FROM messages WHERE session_id = ? ORDER BY rowid ASC"
            async with db.execute(sql, (session_id,)) as c:
                return [self._to_msg(r) for r in await c.fetchall()]
    async def list_messages_page(
        self, session_id: str, *, before_id: str | None = None, limit: int = 20
    ) -> tuple[list[e.ChatMessage], bool]:
        async with self._connect() as db:
            if before_id is not None:
                if (rowid := await self._anchor_rowid(db, session_id, before_id)) is None:
                    return [], False
                where, params = "session_id = ? AND rowid < ?", (session_id, rowid, limit + 1)
            else:
                await self._ensure_session(db, session_id)
                where, params = "session_id = ?", (session_id, limit + 1)  # type: ignore[assignment]
            sql = f"SELECT * FROM messages WHERE {where} ORDER BY rowid DESC LIMIT ?"
            async with db.execute(sql, params) as c:
                rows = await c.fetchall()
        return [self._to_msg(r) for r in reversed(rows[:limit])], len(rows) > limit
    async def truncate_messages_from(
        self, session_id: str, from_message_id: str
    ) -> list[e.ChatMessage]:
        async with self._connect() as db:
            if (rowid := await self._anchor_rowid(db, session_id, from_message_id)) is None:
                raise DomainError(f"Message '{from_message_id}' missing.", 404, "MESSAGE_NOT_FOUND")
            q = "FROM messages WHERE session_id = ? AND rowid >= ?"
            async with db.execute(f"SELECT * {q} ORDER BY rowid ASC", (session_id, rowid)) as cur:
                deleted = [self._to_msg(r) for r in await cur.fetchall()]
            if deleted:
                await db.execute(f"DELETE {q}", (session_id, rowid))
                await db.commit()
        return deleted
    @staticmethod
    def _to_msg(row: aiosqlite.Row) -> e.ChatMessage:
        meta: dict[str, object] = {}
        with contextlib.suppress(IndexError, TypeError, ValueError):
            meta = p if isinstance(p := json.loads(row["metadata_json"] or "{}"), dict) else {}
        rcf, tr = meta.get("changed_files"), None
        if isinstance(rt := meta.get("trace"), dict):
            with contextlib.suppress(ValueError):
                tr = e.TurnTrace.model_validate(rt)
        cf = [str(p) for p in rcf if isinstance(p, str)] if isinstance(rcf, list) else []
        return e.ChatMessage(
            id=row["id"], session_id=row["session_id"], role=row["role"], content=row["content"],
            thinking=row["thinking"], tool_calls=json.loads(row["tool_calls_json"]),
            checkpoint_id=v if isinstance(v := meta.get("checkpoint_id"), str) and v else None,
            changed_files=cf,
            verification_stamp=s if (s := meta.get("verification_stamp")) in _STAMPS else None,  # type: ignore[arg-type]
            trace=tr, created_at=row["created_at"],
        )
    @staticmethod
    def _to_session(row: aiosqlite.Row) -> e.Session:
        d = dict(row)
        raw = d.pop("pending_interrupt_json", None)
        d["pending_interrupt"] = e.PendingInterrupt.model_validate_json(raw) if raw else None
        return e.Session.model_validate(d)

SessionRepository = SQLiteSessionRepository
