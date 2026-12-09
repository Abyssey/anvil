"""Public Deep Module entry point for the agent vertical slice."""

from __future__ import annotations

from backend.app.domains.agent.artifacts.entities import (
    ArtifactDoc,
    ArtifactKind,
    WalkthroughChunk,
    WalkthroughPlan,
)
from backend.app.domains.agent.artifacts.router import router as artifacts_router
from backend.app.domains.agent.artifacts.store import ArtifactStore
from backend.app.domains.agent.graph_cache import open_checkpointer
from backend.app.domains.agent.harness import (
    AgentResumeRequest,
    AgentRunRequest,
    DeepAgentHarness,
)
from backend.app.domains.agent.mcp import McpConfigStore, McpToolRuntime
from backend.app.domains.agent.model_adapter import ModelFactory, ReasoningChatOpenAI
from backend.app.domains.agent.prompt_inspector import PromptInspector
from backend.app.domains.agent.router import router
from backend.app.domains.agent.sandbox.ui_quality import SystomicRunner, UiQualitySettingsStore
from backend.app.domains.agent.stream_events import HarnessEvent, extract_thinking

__all__ = [
    "AgentResumeRequest",
    "AgentRunRequest",
    "ArtifactDoc",
    "ArtifactKind",
    "ArtifactStore",
    "DeepAgentHarness",
    "HarnessEvent",
    "McpConfigStore",
    "McpToolRuntime",
    "ModelFactory",
    "PromptInspector",
    "ReasoningChatOpenAI",
    "SystomicRunner",
    "UiQualitySettingsStore",
    "WalkthroughChunk",
    "WalkthroughPlan",
    "artifacts_router",
    "extract_thinking",
    "open_checkpointer",
    "router",
]
