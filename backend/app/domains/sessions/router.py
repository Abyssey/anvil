"""Thin HTTP endpoints for chat sessions, messages, revert, steer, and SSE streams."""

from __future__ import annotations

import contextlib
from collections.abc import AsyncIterable, AsyncIterator
from typing import Annotated, Literal

from fastapi import APIRouter, Body, Depends, File, Query, Request, UploadFile, status
from fastapi.responses import FileResponse
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel, model_validator

from backend.app.domains.sessions import entities as e
from backend.app.domains.workspace import WorktreeMergePreview
from backend.app.shared.dependencies import LLMCredentialsDep, SessionServiceDep

router = APIRouter(prefix="/api/sessions", tags=["sessions"])
_Decision = Annotated[
    Literal["approve", "approve_session", "revise", "deny", "answer", "skip"],
    Body(embed=True),
]


class _CreateReq(BaseModel):
    project_id: str | None = None
    workspace_path: str | None = None
    mode: e.RunMode = e.RunMode.APPROVE
    title: str = "New Session"


class _UpdateReq(BaseModel):
    title: str | None = None
    workspace_path: str | None = None
    mode: e.RunMode | None = None
    is_pinned: bool | None = None


class _MergeWorktreeReq(BaseModel):
    strategy: Literal["squash", "merge"] = "squash"
    commit_message: str = ""
    cleanup: bool = True


class _StreamMessageReq(BaseModel):
    content: str = ""
    mode: e.RunMode | None = None
    pinned_skills: list[str] | None = None
    attachment_ids: list[str] | None = None
    mentioned_paths: list[str] | None = None
    review_source_session_id: str | None = None

    @model_validator(mode="after")
    def _require_content_or_attachment(self) -> _StreamMessageReq:
        has_atts = bool([a for a in (self.attachment_ids or ()) if a and a.strip()])
        if not self.content.strip() and not has_atts:
            raise ValueError("content or attachment_ids is required")
        return self


class _BtwReq(BaseModel):
    question: str
    mentioned_paths: list[str] | None = None

    @model_validator(mode="after")
    def _require_question(self) -> _BtwReq:
        if not self.question.strip():
            raise ValueError("question must not be empty")
        return self


class _ForkReq(BaseModel):
    up_to_message_id: str | None = None
    title: str | None = None


class _ReviewReq(BaseModel):
    focus: str | None = None


@router.get("")
async def list_sessions(svc: SessionServiceDep) -> list[e.Session]:
    return await svc.list_sessions()


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_session(body: _CreateReq, svc: SessionServiceDep) -> e.Session:
    return await svc.create_session(**body.model_dump())


@router.get("/{session_id}")
async def get_session(
    session_id: str, svc: SessionServiceDep, limit: Annotated[int, Query(ge=1, le=200)] = 20
) -> dict[str, object]:
    s, msgs, more = await svc.get_session_detail(session_id, limit=limit)
    return {"session": s, "messages": msgs, "has_more_messages": more}


@router.get("/{session_id}/messages")
async def list_session_messages(
    session_id: str, svc: SessionServiceDep,
    before_id: Annotated[str | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 20,
) -> dict[str, object]:
    msgs, more = await svc.list_messages_page(session_id, before_id=before_id, limit=limit)
    return {"messages": msgs, "has_more": more}


@router.patch("/{session_id}")
async def update_session(session_id: str, body: _UpdateReq, svc: SessionServiceDep) -> e.Session:
    return await svc.update_session(session_id, **body.model_dump())


@router.delete("/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_session(
    session_id: str,
    svc: SessionServiceDep,
    worktree: Annotated[Literal["keep", "remove"] | None, Query()] = None,
) -> None:
    await svc.delete_session(session_id, worktree=worktree)


@router.post("/{session_id}/worktree")
async def enable_session_worktree(session_id: str, svc: SessionServiceDep) -> e.Session:
    return await svc.enable_worktree(session_id)


@router.delete("/{session_id}/worktree")
async def disable_session_worktree(session_id: str, svc: SessionServiceDep) -> e.Session:
    return await svc.disable_worktree(session_id)


@router.get("/{session_id}/worktree/merge-preview")
async def preview_session_worktree_merge(
    session_id: str, svc: SessionServiceDep
) -> WorktreeMergePreview:
    return await svc.preview_worktree_merge(session_id)


@router.post("/{session_id}/worktree/merge")
async def merge_session_worktree(
    session_id: str, body: _MergeWorktreeReq, svc: SessionServiceDep
) -> e.WorktreeMergeSessionResult:
    return await svc.merge_worktree(
        session_id,
        strategy=body.strategy,
        commit_message=body.commit_message,
        cleanup=body.cleanup,
    )


@router.post("/{session_id}/revert")
async def revert_session_turn(
    session_id: str, message_id: Annotated[str, Body(embed=True, min_length=1)],
    svc: SessionServiceDep,
) -> e.RevertSessionResult:
    return await svc.revert_from_message(session_id, message_id)


@router.post("/{session_id}/compact")
async def compact_session_history(
    session_id: str, creds: LLMCredentialsDep, svc: SessionServiceDep,
    focus: Annotated[str | None, Body(embed=True)] = None,
) -> e.CompactSessionResult:
    return await svc.compact_session(session_id, creds=creds, focus=focus)


@router.post("/{session_id}/steer", status_code=status.HTTP_202_ACCEPTED)
async def steer_session_run(
    session_id: str, content: Annotated[str, Body(min_length=1)],
    svc: SessionServiceDep, pinned_skills: Annotated[list[str] | None, Body()] = None,
) -> e.SteerSessionResult:
    return await svc.steer_session(session_id, content, pinned_skills=pinned_skills)


async def _val_start(
    session_id: str,
    body: _StreamMessageReq,
    _c: LLMCredentialsDep,
    svc: SessionServiceDep,
) -> _StreamMessageReq:
    await svc.validate_stream_start(
        session_id, mode=body.mode, attachment_ids=body.attachment_ids
    )
    return body


async def _val_btw(
    session_id: str,
    body: _BtwReq,
    _c: LLMCredentialsDep,
    svc: SessionServiceDep,
) -> _BtwReq:
    await svc.get_session(session_id)
    return body


async def _val_resume(session_id: str, decision: _Decision, svc: SessionServiceDep) -> None:
    await svc.validate_resume(session_id, decision)


async def _sse_events(
    request: Request, stream_gen: AsyncIterator[e.StreamEvent]
) -> AsyncIterable[ServerSentEvent]:
    if callable(getattr(stream_gen, "aclose", None)):
        cbs = getattr(request.state, "_sse_stream_generators", None)
        request.state._sse_stream_generators = [*(cbs if isinstance(cbs, list) else ()), stream_gen]
    async with contextlib.aclosing(stream_gen):
        async for ev in stream_gen:
            yield ServerSentEvent(event=ev.event, data=ev.data)


@router.post("/{session_id}/attachments", status_code=status.HTTP_201_CREATED)
async def upload_session_attachment(
    session_id: str,
    svc: SessionServiceDep,
    file: Annotated[UploadFile, File()],
) -> e.MessageAttachment:
    raw = await file.read(9 * 1024 * 1024)
    return await svc.upload_attachment(session_id, file.filename or "attachment", raw)


@router.get("/{session_id}/attachments/{attachment_id}")
async def get_session_attachment(
    session_id: str, attachment_id: str, svc: SessionServiceDep
) -> FileResponse:
    blob_path, mime_type = await svc.resolve_attachment_file(session_id, attachment_id)
    return FileResponse(
        path=blob_path,
        media_type=mime_type,
        headers={"X-Content-Type-Options": "nosniff"},
    )


@router.post("/{session_id}/messages/stream", response_class=EventSourceResponse)
async def stream_session_message(
    request: Request,
    session_id: str,
    req: Annotated[_StreamMessageReq, Depends(_val_start)],
    creds: LLMCredentialsDep,
    svc: SessionServiceDep,
) -> AsyncIterable[ServerSentEvent]:
    gen = svc.stream_message(
        session_id=session_id,
        content=req.content,
        mode=req.mode,
        creds=creds,
        pinned_skills=req.pinned_skills,
        attachment_ids=req.attachment_ids,
        mentioned_paths=req.mentioned_paths,
        review_source_session_id=req.review_source_session_id,
    )
    async for ev in _sse_events(request, gen):
        yield ev


@router.post("/{session_id}/btw/stream", response_class=EventSourceResponse)
async def stream_session_btw(
    request: Request,
    session_id: str,
    req: Annotated[_BtwReq, Depends(_val_btw)],
    creds: LLMCredentialsDep,
    svc: SessionServiceDep,
) -> AsyncIterable[ServerSentEvent]:
    gen = svc.stream_btw(
        session_id=session_id,
        question=req.question,
        creds=creds,
        mentioned_paths=req.mentioned_paths,
    )
    async for ev in _sse_events(request, gen):
        yield ev


@router.post("/{session_id}/fork", status_code=status.HTTP_201_CREATED)
async def fork_session(
    session_id: str,
    svc: SessionServiceDep,
    body: _ForkReq | None = None,
) -> e.ForkSessionResult:
    req = body or _ForkReq()
    return await svc.fork_session(
        session_id, up_to_message_id=req.up_to_message_id, title=req.title
    )


@router.post("/{session_id}/review", status_code=status.HTTP_201_CREATED)
async def create_review_session(
    session_id: str,
    svc: SessionServiceDep,
    body: _ReviewReq | None = None,
) -> e.ReviewSessionResult:
    req = body or _ReviewReq()
    return await svc.create_review_session(session_id, focus=req.focus)


@router.post("/{session_id}/resume", response_class=EventSourceResponse)
async def resume_session_interrupt(
    request: Request, session_id: str, decision: _Decision,
    creds: LLMCredentialsDep, svc: SessionServiceDep, _v: Annotated[None, Depends(_val_resume)],
    feedback: Annotated[str | None, Body(embed=True)] = None,
    answers: Annotated[list[e.QuestionAnswer] | None, Body(embed=True)] = None,
) -> AsyncIterable[ServerSentEvent]:
    gen = svc.stream_resume(
        session_id=session_id, decision=decision, feedback=feedback, creds=creds, answers=answers
    )
    async for ev in _sse_events(request, gen):
        yield ev
