"""SQLite repository owning the sessions and messages tables."""

from __future__ import annotations

import contextlib
import json
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from enum import StrEnum
from typing import Literal, Protocol

import aiosqlite

from backend.app.domains.sessions import entities as e
from backend.app.shared.errors import DomainError, SessionNotFoundError
from backend.app.shared.sqlite import SQLiteDatabase

_STAMPS = frozenset({"passed", "failed", "none", "not_needed"})
_SESS_COLS = (
    "(id,project_id,title,workspace_path,workspace_kind,source_workspace_path,"
    "worktree_branch,worktree_base_commit,mode,status,is_pinned,"
    "pending_interrupt_json,created_at,updated_at)"
)
_MSG_COLS = "(id,session_id,role,content,thinking,tool_calls_json,metadata_json,created_at)"


class SessionRepository(Protocol):
    async def list_sessions(self) -> list[e.Session]: ...
    async def list_sessions_for_project(self, project_id: str) -> list[e.Session]: ...
    async def create_session(self, session: e.Session) -> e.Session: ...
    async def get_session(self, session_id: str) -> e.Session: ...
    async def patch_session(
        self, target: e.Session | str, **fields: object
    ) -> e.Session | None: ...
    async def delete_session(self, session_id: str) -> None: ...
    async def append_message(self, message: e.ChatMessage) -> e.ChatMessage: ...
    async def append_messages_batch(self, messages: Sequence[e.ChatMessage]) -> None: ...
    async def has_messages(self, session_id: str) -> bool: ...
    async def list_messages(self, session_id: str) -> list[e.ChatMessage]: ...
    async def list_messages_page(
        self, session_id: str, *, before_id: str | None = None, limit: int = 20
    ) -> tuple[list[e.ChatMessage], bool]: ...
    async def truncate_messages_from(
        self, session_id: str, from_message_id: str
    ) -> list[e.ChatMessage]: ...


async def append_session_message(
    repo: SessionRepository,
    session_id: str,
    role: Literal["user", "assistant"],
    content: str,
    **fields: object,
) -> e.ChatMessage:
    message = e.ChatMessage(
        id=uuid.uuid4().hex[:12], session_id=session_id, role=role, content=content, **fields  # type: ignore[arg-type]
    )
    return await repo.append_message(message)


class SQLiteSessionRepository:
    """Concrete SQLite repository for sessions and conversation messages."""

    def __init__(self, db: SQLiteDatabase) -> None:
        self._db = db

    @staticmethod
    async def _ensure_session(db: aiosqlite.Connection, session_id: str) -> None:
        async with db.execute("SELECT 1 FROM sessions WHERE id = ?", (session_id,)) as cur:
            if await cur.fetchone() is None:
                raise SessionNotFoundError(session_id)

    async def _anchor_rowid(
        self, db: aiosqlite.Connection, session_id: str, message_id: str
    ) -> int | None:
        await self._ensure_session(db, session_id)
        query = "SELECT rowid FROM messages WHERE session_id=? AND id=?"
        async with db.execute(query, (session_id, message_id)) as cur:
            return int(row["rowid"]) if (row := await cur.fetchone()) else None

    async def list_sessions(self) -> list[e.Session]:
        rows = await self._db.fetch_all(
            "SELECT * FROM sessions ORDER BY is_pinned DESC, updated_at DESC"
        )
        return [self._to_session(row) for row in rows]

    async def list_sessions_for_project(self, project_id: str) -> list[e.Session]:
        rows = await self._db.fetch_all(
            "SELECT * FROM sessions WHERE project_id = ? ORDER BY is_pinned DESC, updated_at DESC",
            (project_id,),
        )
        return [self._to_session(row) for row in rows]

    async def create_session(self, session: e.Session) -> e.Session:
        pending_json = (
            session.pending_interrupt.model_dump_json() if session.pending_interrupt else None
        )
        values = (
            session.id, session.project_id, session.title, session.workspace_path,
            session.workspace_kind, session.source_workspace_path, session.worktree_branch,
            session.worktree_base_commit, session.mode.value, session.status.value,
            int(session.is_pinned), pending_json,
            session.created_at.isoformat(), session.updated_at.isoformat(),
        )
        await self._db.execute(
            f"INSERT INTO sessions {_SESS_COLS} VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)", values
        )
        return session

    async def get_session(self, session_id: str) -> e.Session:
        r = await self._db.fetch_one("SELECT * FROM sessions WHERE id = ?", (session_id,))
        if r is None:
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
            elif k == "is_pinned":
                db_cols["is_pinned"] = int(bool(v))
            else:
                db_cols[k] = v.value if isinstance(v, StrEnum) else v
        sets = ", ".join(f"{col}=?" for col in db_cols)
        rc = await self._db.execute(
            f"UPDATE sessions SET {sets} WHERE id=?", (*db_cols.values(), sid)
        )
        if isinstance(target, e.Session):
            if rc == 0:
                raise SessionNotFoundError(sid)
            return target.model_copy(update={**fields, "updated_at": now})
        return None

    async def delete_session(self, session_id: str) -> None:
        if await self._db.execute("DELETE FROM sessions WHERE id = ?", (session_id,)) == 0:
            raise SessionNotFoundError(session_id)

    @staticmethod
    def _serialize_message_row(message: e.ChatMessage) -> tuple[object, ...]:
        tools = json.dumps([tc.model_dump(mode="json") for tc in message.tool_calls])
        trace_dict = message.trace.model_dump(mode="json") if message.trace else None
        compaction_dict = message.compaction.model_dump(mode="json") if message.compaction else None
        attachments_list = (
            [att.model_dump(mode="json") for att in message.attachments]
            if message.attachments
            else None
        )
        pairs = (
            ("checkpoint_id", message.checkpoint_id),
            ("changed_files", list(message.changed_files) or None),
            ("verification_stamp", message.verification_stamp),
            ("trace", trace_dict),
            ("compaction", compaction_dict),
            ("attachments", attachments_list),
            ("mentioned_paths", list(message.mentioned_paths) or None),
            ("review_source_session_id", message.review_source_session_id),
        )
        meta = json.dumps({k: v for k, v in pairs if v is not None}, ensure_ascii=False)
        timestamp = message.created_at.isoformat()
        return (
            message.id, message.session_id, message.role, message.content,
            message.thinking, tools, meta, timestamp,
        )

    async def append_message(self, message: e.ChatMessage) -> e.ChatMessage:
        values = self._serialize_message_row(message)
        await self._db.execute(f"INSERT INTO messages {_MSG_COLS} VALUES (?,?,?,?,?,?,?,?)", values)
        return message

    async def append_messages_batch(self, messages: Sequence[e.ChatMessage]) -> None:
        if not messages:
            return
        rows = [self._serialize_message_row(m) for m in messages]
        sql = f"INSERT INTO messages {_MSG_COLS} VALUES (?,?,?,?,?,?,?,?)"
        async with self._db.connect() as db:
            await db.executemany(sql, rows)
            await db.commit()

    async def has_messages(self, session_id: str) -> bool:
        row = await self._db.fetch_one(
            "SELECT 1 FROM messages WHERE session_id = ? LIMIT 1", (session_id,)
        )
        return row is not None

    async def list_messages(self, session_id: str) -> list[e.ChatMessage]:
        async with self._db.read_connect() as db:
            await self._ensure_session(db, session_id)
            sql = "SELECT * FROM messages WHERE session_id = ? ORDER BY rowid ASC"
            async with db.execute(sql, (session_id,)) as c:
                return [self._to_msg(r) for r in await c.fetchall()]

    async def list_messages_page(
        self, session_id: str, *, before_id: str | None = None, limit: int = 20
    ) -> tuple[list[e.ChatMessage], bool]:
        async with self._db.read_connect() as db:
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
        async with self._db.connect() as db:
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
        rcf, tr, cmp_meta = meta.get("changed_files"), None, None
        if isinstance(rt := meta.get("trace"), dict):
            with contextlib.suppress(ValueError):
                tr = e.TurnTrace.model_validate(rt)
        if isinstance(rc := meta.get("compaction"), dict):
            with contextlib.suppress(ValueError):
                cmp_meta = e.CompactionMetadata.model_validate(rc)
        atts: list[e.MessageAttachment] = []
        if isinstance(raw_atts := meta.get("attachments"), list):
            for item in raw_atts:
                if isinstance(item, dict):
                    with contextlib.suppress(ValueError):
                        atts.append(e.MessageAttachment.model_validate(item))
        rmp = meta.get("mentioned_paths")
        mp = [str(p) for p in rmp if isinstance(p, str)] if isinstance(rmp, list) else []
        rev_src = (
            rv
            if isinstance(rv := meta.get("review_source_session_id"), str) and rv
            else None
        )
        cf = [str(p) for p in rcf if isinstance(p, str)] if isinstance(rcf, list) else []
        return e.ChatMessage(
            id=row["id"], session_id=row["session_id"], role=row["role"], content=row["content"],
            thinking=row["thinking"], tool_calls=json.loads(row["tool_calls_json"]),
            checkpoint_id=v if isinstance(v := meta.get("checkpoint_id"), str) and v else None,
            changed_files=cf,
            verification_stamp=s if (s := meta.get("verification_stamp")) in _STAMPS else None,  # type: ignore[arg-type]
            trace=tr, compaction=cmp_meta,
            attachments=atts, mentioned_paths=mp, review_source_session_id=rev_src,
            created_at=row["created_at"],
        )

    @staticmethod
    def _to_session(row: aiosqlite.Row) -> e.Session:
        d = dict(row)
        raw = d.pop("pending_interrupt_json", None)
        d["pending_interrupt"] = e.PendingInterrupt.model_validate_json(raw) if raw else None
        d["workspace_kind"] = d.get("workspace_kind") or "local"
        d["is_pinned"] = bool(d.get("is_pinned", False))
        return e.Session.model_validate(d)
