"""Thin HTTP endpoints for session artifacts and walkthrough plans."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Body

from backend.app.domains.agent.artifacts.entities import ArtifactDoc, ArtifactKind
from backend.app.shared.dependencies import ArtifactStoreDep, SessionServiceDep
from backend.app.shared.errors import PathEscapeError

router = APIRouter(prefix="/api/sessions/{session_id}/artifacts", tags=["artifacts"])


@router.get("")
async def list_session_artifacts(session_id: str, store: ArtifactStoreDep) -> dict[str, object]:
    artifacts, plan, versions = await asyncio.to_thread(
        lambda: (
            store.list_artifacts(session_id),
            store.get_walkthrough_plan(session_id),
            store.list_plan_versions(session_id),
        )
    )
    return {"artifacts": artifacts, "walkthrough_plan": plan, "plan_versions": versions}


@router.get("/{kind}")
async def get_session_artifact(
    session_id: str, kind: ArtifactKind, store: ArtifactStoreDep
) -> ArtifactDoc:
    return await asyncio.to_thread(store.get_artifact, session_id, kind)


@router.post("/{kind}/save")
async def save_artifact_to_workspace(
    session_id: str, kind: ArtifactKind,
    workspace_path: Annotated[str, Body(min_length=1)],
    relative_path: Annotated[str, Body(min_length=1)],
    store: ArtifactStoreDep, svc: SessionServiceDep,
) -> dict[str, str]:
    sess_ws = await svc.get_session_workspace(session_id)
    if Path(workspace_path).expanduser().resolve() != sess_ws:
        raise PathEscapeError(workspace_path)
    saved = await asyncio.to_thread(
        store.save_to_workspace, session_id, kind,
        workspace_path=str(sess_ws), relative_path=relative_path,
    )
    return {"saved_path": str(saved)}
