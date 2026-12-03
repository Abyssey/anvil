"""HTTP endpoints for agent configuration, LLM connectivity, and prompt inspection."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query

from backend.app.domains.agent.prompt_inspector import PromptPreviewResponse
from backend.app.shared import dependencies as deps

router = APIRouter(prefix="/api/agent", tags=["agent"])
ReqStr = Annotated[str, Query(min_length=1)]
QStr = Annotated[str, Query()]


@router.post("/llm-ping")
async def ping_llm(
    creds: deps.LLMCredentialsDep, model_factory: deps.ModelFactoryDep
) -> dict[str, object]:
    return await model_factory.ping_llm(creds)


@router.get("/prompt-preview")
async def prompt_preview(
    path: ReqStr, inspector: deps.PromptInspectorDep, mode: QStr = "ask"
) -> PromptPreviewResponse:
    return await inspector.inspect_prompt_preview(path, mode=mode)
