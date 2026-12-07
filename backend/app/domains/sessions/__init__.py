"""Public Deep Module entry point for the sessions vertical slice."""

from __future__ import annotations

from backend.app.domains.sessions.entities import (
    ChatMessage,
    CompactSessionResult,
    ModelStepMetric,
    PendingInterrupt,
    RevertSessionResult,
    RunMode,
    Session,
    SessionStatus,
    SteerSessionResult,
    StreamEvent,
    WorktreeMergeSessionResult,
)
from backend.app.domains.sessions.repository import SessionRepository, SQLiteSessionRepository
from backend.app.domains.sessions.router import router
from backend.app.domains.sessions.service import SessionService

__all__ = [
    "ChatMessage",
    "CompactSessionResult",
    "ModelStepMetric",
    "PendingInterrupt",
    "RevertSessionResult",
    "RunMode",
    "SQLiteSessionRepository",
    "Session",
    "SessionRepository",
    "SessionService",
    "SessionStatus",
    "SteerSessionResult",
    "StreamEvent",
    "WorktreeMergeSessionResult",
    "router",
]
