"""Session domain entities (conversations, messages, trace metrics, HITL)."""

from __future__ import annotations

from datetime import UTC, datetime
from enum import StrEnum
from typing import Literal

from pydantic import BaseModel, Field


def _now() -> datetime:
    return datetime.now(UTC)


class RunMode(StrEnum):
    ASK = "ask"
    APPROVE = "approve"
    PLAN = "plan"
    AUTO = "auto"


class SessionStatus(StrEnum):
    IDLE = "idle"
    RUNNING = "running"
    AWAITING_APPROVAL = "awaiting_approval"
    ERROR = "error"


class ToolCallRecord(BaseModel):
    id: str = ""
    name: str
    args: dict[str, object] = {}
    output: str = ""
    status: str = "running"
    subagent: str | None = None
    parent_id: str | None = None
    duration_ms: int | None = None


class ModelStepMetric(BaseModel):
    step_index: int
    duration_ms: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    has_thinking: bool = False
    thinking: str = ""
    tool_names: list[str] = []
    tool_call_ids: list[str] = []
    subagent: str | None = None


class TurnTrace(BaseModel):
    duration_ms: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    steps: list[ModelStepMetric] = []


class CompactionMetadata(BaseModel):
    before_tokens: int = 0
    after_tokens: int = 0
    compacted_messages: int = 0
    focus: str | None = None


class MessageAttachment(BaseModel):
    id: str
    filename: str
    mime_type: str
    size_bytes: int
    url: str
    kind: Literal["image", "text"] = "image"


class ChatMessage(BaseModel):
    id: str
    session_id: str
    role: Literal["user", "assistant"]
    content: str
    thinking: str = ""
    tool_calls: list[ToolCallRecord] = []
    checkpoint_id: str | None = None
    changed_files: list[str] = []
    verification_stamp: Literal["passed", "failed", "none", "not_needed"] | None = None
    trace: TurnTrace | None = None
    compaction: CompactionMetadata | None = None
    attachments: list[MessageAttachment] = []
    mentioned_paths: list[str] = []
    review_source_session_id: str | None = None
    created_at: datetime = Field(default_factory=_now)


class QuestionOption(BaseModel):
    label: str
    description: str | None = None
    recommended: bool = False


class UserQuestionItem(BaseModel):
    question: str
    options: list[QuestionOption] = []


class QuestionAnswer(BaseModel):
    question: str
    selected_option: str | None = None
    custom_text: str | None = None
    skipped: bool = False


class PendingInterrupt(BaseModel):
    kind: Literal[
        "plan_review",
        "file_approval",
        "shell_approval",
        "mcp_tool_approval",
        "user_question",
    ]
    summary: str
    artifact_kind: str | None = None
    command: str | None = None
    workspace: str | None = None
    reason: str | None = None
    questions: list[UserQuestionItem] = []


class Session(BaseModel):
    id: str
    project_id: str | None = None
    title: str
    workspace_path: str
    workspace_kind: Literal["local", "worktree"] = "local"
    source_workspace_path: str | None = None
    worktree_branch: str | None = None
    worktree_base_commit: str | None = None
    mode: RunMode = RunMode.APPROVE
    status: SessionStatus = SessionStatus.IDLE
    is_pinned: bool = False
    pending_interrupt: PendingInterrupt | None = None
    created_at: datetime = Field(default_factory=_now)
    updated_at: datetime = Field(default_factory=_now)


class StreamEvent(BaseModel):
    event: str
    data: dict[str, object] = {}


class RevertSessionResult(BaseModel):
    session: Session
    messages: list[ChatMessage]
    has_more_messages: bool = False
    reverted_files: list[str] = []
    rewound_user_prompt: str | None = None


class SteerSessionResult(BaseModel):
    accepted: bool = True
    steer_id: str
    session_id: str


class CompactSessionResult(BaseModel):
    session: Session
    summary_message: ChatMessage
    before_tokens: int
    after_tokens: int
    compacted_messages: int
    focus: str | None = None


class WorktreeMergeSessionResult(BaseModel):
    session: Session
    merged_commit: str
    target_branch: str
    strategy: Literal["squash", "merge"]
    cleaned_up: bool


class ForkSessionResult(BaseModel):
    session: Session
    messages: list[ChatMessage]
    has_more_messages: bool = False


class ReviewSessionResult(BaseModel):
    session: Session
    source_session_id: str
    review_prompt: str
    dirty_file_count: int
