"""Pydantic schemas for MCP server management and tool inspection."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

McpTransport = Literal["stdio", "http", "sse"]
McpScope = Literal["global", "project"]


class McpServerConfig(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    scope: McpScope = "global"
    transport: McpTransport = "stdio"
    command: str | None = None
    args: list[str] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)
    cwd: str | None = None
    url: str | None = None
    headers: dict[str, str] = Field(default_factory=dict)
    enabled: bool = True
    description: str = ""
    secret_keys: list[str] = Field(default_factory=list)


class McpServerUpsertRequest(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    scope: McpScope = "global"
    transport: McpTransport = "stdio"
    command: str | None = None
    args: list[str] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)
    cwd: str | None = None
    url: str | None = None
    headers: dict[str, str] = Field(default_factory=dict)
    enabled: bool = True
    description: str = ""
    workspace_path: str | None = None
    project_id: str | None = None


class McpServerToggleRequest(BaseModel):
    project_id: str = Field(min_length=1)
    name: str = Field(min_length=1, max_length=64)
    enabled: bool


class McpStateResponse(BaseModel):
    project_id: str
    disabled_servers: list[str] = Field(default_factory=list)


class McpTestRequest(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    scope: McpScope = "global"
    transport: McpTransport = "stdio"
    command: str | None = None
    args: list[str] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)
    cwd: str | None = None
    url: str | None = None
    headers: dict[str, str] = Field(default_factory=dict)
    workspace_path: str | None = None


class McpToolInfo(BaseModel):
    name: str
    qualified_name: str
    description: str = ""
    read_only: bool = False
    destructive: bool = False


class McpTestResult(BaseModel):
    ok: bool
    server_name: str
    tool_count: int = 0
    tools: list[McpToolInfo] = Field(default_factory=list)
    error: str | None = None
