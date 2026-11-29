"""Thin FastAPI router for reading and exporting session artifacts."""

from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi import APIRouter
from pydantic import BaseModel, Field

from backend.app.domains.artifacts.entities import ArtifactDoc, ArtifactKind, WalkthroughPlan
from backend.app.shared.dependencies import ArtifactStoreDep, SessionServiceDep
from backend.app.shared.errors import PathEscapeError

router = APIRouter(prefix="/api/sessions/{session_id}/artifacts", tags=["artifacts"])


class ArtifactBundleResponse(BaseModel):
    artifacts: list[ArtifactDoc]
    walkthrough_plan: WalkthroughPlan | None = None


class SaveArtifactRequest(BaseModel):
    workspace_path: str = Field(min_length=1)
    relative_path: str = Field(min_length=1)


class SaveArtifactResponse(BaseModel):
    saved_path: str


@router.get("")
async def list_session_artifacts(
    session_id: str,
    store: ArtifactStoreDep,
) -> ArtifactBundleResponse:
    artifacts, plan = await asyncio.to_thread(
        lambda: (store.list_artifacts(session_id), store.get_walkthrough_plan(session_id))
    )
    return ArtifactBundleResponse(artifacts=artifacts, walkthrough_plan=plan)


@router.get("/{kind}")
async def get_session_artifact(
    session_id: str,
    kind: ArtifactKind,
    store: ArtifactStoreDep,
) -> ArtifactDoc:
    return await asyncio.to_thread(store.get_artifact, session_id, kind)


@router.post("/{kind}/save")
async def save_artifact_to_workspace(
    session_id: str,
    kind: ArtifactKind,
    body: SaveArtifactRequest,
    store: ArtifactStoreDep,
    session_service: SessionServiceDep,
) -> SaveArtifactResponse:
    session, _, _ = await session_service.get_session_detail_page(session_id, limit=1)
    req_ws = Path(body.workspace_path).expanduser().resolve()
    sess_ws = Path(session.workspace_path).expanduser().resolve()
    if req_ws != sess_ws:
        raise PathEscapeError(body.workspace_path)
    saved = await asyncio.to_thread(
        store.save_to_workspace,
        session_id,
        kind,
        workspace_path=str(sess_ws),
        relative_path=body.relative_path,
    )
    return SaveArtifactResponse(saved_path=str(saved))
