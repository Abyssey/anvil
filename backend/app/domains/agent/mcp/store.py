"""Global and per-project MCP server configuration store with secret masking."""

from __future__ import annotations

import contextlib
import json
import re
from collections.abc import Mapping
from pathlib import Path
from urllib.parse import urlsplit

from backend.app.domains.agent.mcp import entities as e
from backend.app.shared import fs
from backend.app.shared.errors import DomainError, InvalidWorkspaceError, PathEscapeError

MASKED_SECRET_VALUE = "••••••••"
GLOBAL_MCP_FILENAME = "mcp.json"
PROJECT_MCP_FILENAME = ".mcp.json"
MCP_SETTINGS_FILENAME = "mcp-settings.json"
_SERVER_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
_SENSITIVE_ENV_TOKENS = (
    "KEY",
    "TOKEN",
    "SECRET",
    "PASS",
    "AUTH",
    "CREDENTIAL",
    "PRIVATE",
    "COOKIE",
)


def _validate_server_name(name: str) -> str:
    clean = name.strip()
    if not _SERVER_NAME_RE.fullmatch(clean):
        raise DomainError(
            "MCP server name must start with a letter/digit and contain only A-Z, a-z, 0-9, _, -.",
            400,
            "INVALID_MCP_SERVER_NAME",
        )
    return clean


def _validate_url(raw_url: str | None) -> str:
    url = (raw_url or "").strip()
    if not url or any(ch in url for ch in ("\r", "\n", "\x00")):
        raise DomainError("MCP server URL is required.", 400, "INVALID_MCP_CONFIG")
    parsed = urlsplit(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise DomainError("MCP URL must use http:// or https://.", 400, "INVALID_MCP_CONFIG")
    if parsed.username or parsed.password:
        raise DomainError("MCP URL must not embed credentials.", 400, "INVALID_MCP_CONFIG")
    return url


def _is_sensitive_env_key(key: str) -> bool:
    upper = key.upper()
    return any(tok in upper for tok in _SENSITIVE_ENV_TOKENS)


def _mask_server(cfg: e.McpServerConfig) -> e.McpServerConfig:
    secret_keys: list[str] = []
    masked_env: dict[str, str] = {}
    for k, v in cfg.env.items():
        if _is_sensitive_env_key(k) and v:
            masked_env[k] = MASKED_SECRET_VALUE
            secret_keys.append(f"env:{k}")
        else:
            masked_env[k] = v
    masked_headers: dict[str, str] = {}
    for k, v in cfg.headers.items():
        if v:
            masked_headers[k] = MASKED_SECRET_VALUE
            secret_keys.append(f"header:{k}")
        else:
            masked_headers[k] = v
    return cfg.model_copy(
        update={"env": masked_env, "headers": masked_headers, "secret_keys": sorted(secret_keys)}
    )


def _parse_entry(
    name: str, raw: Mapping[str, object], *, scope: e.McpScope, disabled: frozenset[str]
) -> e.McpServerConfig | None:
    if not _SERVER_NAME_RE.fullmatch(name):
        return None
    raw_url = str(raw.get("url") or "").strip() or None
    raw_cmd = str(raw.get("command") or "").strip() or None
    raw_t = str(raw.get("transport") or raw.get("type") or "").strip().lower()
    transport: e.McpTransport
    if raw_t in {"http", "streamable_http", "streamable-http"}:
        transport = "http"
    elif raw_t == "sse":
        transport = "sse"
    elif raw_t == "stdio":
        transport = "stdio"
    elif raw_url:
        transport = "sse" if raw_url.rstrip("/").endswith("/sse") else "http"
    elif raw_cmd:
        transport = "stdio"
    else:
        return None

    raw_args = raw.get("args")
    args = [str(a) for a in raw_args if isinstance(a, str)] if isinstance(raw_args, list) else []
    raw_env = raw.get("env")
    env = (
        {str(k): str(v) for k, v in raw_env.items() if isinstance(k, str) and v is not None}
        if isinstance(raw_env, Mapping)
        else {}
    )
    raw_hdrs = raw.get("headers")
    headers = (
        {str(k): str(v) for k, v in raw_hdrs.items() if isinstance(k, str) and v is not None}
        if isinstance(raw_hdrs, Mapping)
        else {}
    )
    cwd = str(raw.get("cwd") or "").strip() or None
    desc = str(raw.get("description") or "").strip()
    base_enabled = bool(raw.get("enabled", True))
    return e.McpServerConfig(
        name=name,
        scope=scope,
        transport=transport,
        command=raw_cmd if transport == "stdio" else None,
        args=args if transport == "stdio" else [],
        env=env if transport == "stdio" else {},
        cwd=cwd if transport == "stdio" else None,
        url=raw_url if transport in {"http", "sse"} else None,
        headers=headers if transport in {"http", "sse"} else {},
        enabled=base_enabled and (name not in disabled),
        description=desc,
    )


def _serialize_entry(cfg: e.McpServerConfig) -> dict[str, object]:
    out: dict[str, object] = {"transport": cfg.transport}
    if cfg.description:
        out["description"] = cfg.description
    if not cfg.enabled:
        out["enabled"] = False
    if cfg.transport == "stdio":
        out["command"] = cfg.command or ""
        if cfg.args:
            out["args"] = list(cfg.args)
        if cfg.env:
            out["env"] = dict(cfg.env)
        if cfg.cwd:
            out["cwd"] = cfg.cwd
    else:
        out["url"] = cfg.url or ""
        if cfg.headers:
            out["headers"] = dict(cfg.headers)
    return out


class McpConfigStore:
    """Persist and merge global DATA_DIR/mcp.json and project .mcp.json servers."""

    def __init__(self, *, data_dir: Path, project_settings_root: Path | None = None) -> None:
        self._global_path = (data_dir / GLOBAL_MCP_FILENAME).resolve()
        self._settings_root = (
            project_settings_root.resolve()
            if project_settings_root is not None
            else (data_dir / "memories" / "projects").resolve()
        )

    @staticmethod
    def _validate_ws(ws_path: str | None) -> Path:
        if not ws_path or not ws_path.strip():
            raise InvalidWorkspaceError(ws_path or "", "Workspace path is required")
        res = Path(ws_path).expanduser().resolve()
        if not res.is_dir():
            raise InvalidWorkspaceError(str(res))
        return res

    def _config_file(self, scope: e.McpScope, workspace_path: str | None) -> Path:
        if scope == "project":
            return self._validate_ws(workspace_path) / PROJECT_MCP_FILENAME
        return self._global_path

    def _read_raw_map(self, path: Path) -> dict[str, dict[str, object]]:
        if not path.is_file():
            return {}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        servers = data.get("mcpServers") if isinstance(data, dict) else None
        if not isinstance(servers, dict):
            return {}
        return {
            str(k): dict(v)
            for k, v in servers.items()
            if isinstance(k, str) and isinstance(v, Mapping)
        }

    def _write_raw_map(self, path: Path, servers: dict[str, dict[str, object]]) -> None:
        payload = {"mcpServers": servers}
        fs.atomic_write(path, json.dumps(payload, indent=2, ensure_ascii=False) + "\n")

    def get_disabled_servers(self, project_id: str | None) -> frozenset[str]:
        if not project_id or not project_id.strip():
            return frozenset()
        with contextlib.suppress(PathEscapeError, OSError, ValueError):
            path = fs.safe_child_dir(self._settings_root, project_id) / MCP_SETTINGS_FILENAME
            if path.is_file():
                raw = json.loads(path.read_text(encoding="utf-8"))
                vals = raw.get("disabled_servers") if isinstance(raw, dict) else None
                if isinstance(vals, list):
                    return frozenset(
                        str(x).strip() for x in vals if isinstance(x, str) and x.strip()
                    )
        return frozenset()

    def set_server_enabled(self, project_id: str, name: str, enabled: bool) -> list[str]:
        sname = _validate_server_name(name)
        path = fs.safe_child_dir(self._settings_root, project_id) / MCP_SETTINGS_FILENAME
        disabled = set(self.get_disabled_servers(project_id))
        if enabled:
            disabled.discard(sname)
        else:
            disabled.add(sname)
        ordered = sorted(disabled)
        fs.atomic_write(path, json.dumps({"disabled_servers": ordered}, indent=2) + "\n")
        return ordered

    def _load_unmasked(
        self, workspace_path: str | None = None, project_id: str | None = None
    ) -> list[e.McpServerConfig]:
        disabled = self.get_disabled_servers(project_id)
        entries: list[e.McpServerConfig] = []
        for name, raw in sorted(self._read_raw_map(self._global_path).items()):
            if (cfg := _parse_entry(name, raw, scope="global", disabled=disabled)) is not None:
                entries.append(cfg)
        if workspace_path and workspace_path.strip():
            ws_dir = Path(workspace_path).expanduser().resolve()
            if ws_dir.is_dir():
                for name, raw in sorted(self._read_raw_map(ws_dir / PROJECT_MCP_FILENAME).items()):
                    cfg = _parse_entry(name, raw, scope="project", disabled=disabled)
                    if cfg is not None:
                        entries.append(cfg)
        return entries

    def list_servers(
        self, *, workspace_path: str | None = None, project_id: str | None = None
    ) -> list[e.McpServerConfig]:
        return [_mask_server(cfg) for cfg in self._load_unmasked(workspace_path, project_id)]

    def resolve_active_servers(
        self, *, workspace_path: str | None = None, project_id: str | None = None
    ) -> list[e.McpServerConfig]:
        """Return enabled unmasked server configs (project overrides global on same name)."""
        merged: dict[str, e.McpServerConfig] = {}
        for cfg in self._load_unmasked(workspace_path, project_id):
            if cfg.enabled:
                merged[cfg.name] = cfg
            else:
                merged.pop(cfg.name, None)
        return list(merged.values())

    def resolve_for_test(self, req: e.McpTestRequest) -> e.McpServerConfig:
        """Build validated unmasked config for testing, restoring masked placeholders from disk."""
        sname = _validate_server_name(req.name)
        existing_map = self._read_raw_map(
            self._global_path
            if req.scope == "global"
            else (
                self._validate_ws(req.workspace_path) / PROJECT_MCP_FILENAME
                if req.workspace_path
                else self._global_path
            )
        )
        prev = _parse_entry(
            sname, existing_map.get(sname, {}), scope=req.scope, disabled=frozenset()
        )
        return self._validate_and_merge(
            name=sname,
            scope=req.scope,
            transport=req.transport,
            command=req.command,
            args=req.args,
            env=req.env,
            cwd=req.cwd,
            url=req.url,
            headers=req.headers,
            enabled=True,
            description="",
            previous=prev,
        )

    @staticmethod
    def _validate_and_merge(
        *,
        name: str,
        scope: e.McpScope,
        transport: e.McpTransport,
        command: str | None,
        args: list[str],
        env: dict[str, str],
        cwd: str | None,
        url: str | None,
        headers: dict[str, str],
        enabled: bool,
        description: str,
        previous: e.McpServerConfig | None,
    ) -> e.McpServerConfig:
        clean_env: dict[str, str] = {}
        clean_headers: dict[str, str] = {}
        if transport == "stdio":
            cmd = (command or "").strip()
            if not cmd:
                raise DomainError(
                    "Command is required for stdio MCP servers.", 400, "INVALID_MCP_CONFIG"
                )
            for k, v in env.items():
                ck = k.strip()
                if not ck:
                    continue
                if v == MASKED_SECRET_VALUE and previous and ck in previous.env:
                    clean_env[ck] = previous.env[ck]
                else:
                    clean_env[ck] = v
            return e.McpServerConfig(
                name=name,
                scope=scope,
                transport="stdio",
                command=cmd,
                args=[a for a in args if a != ""],
                env=clean_env,
                cwd=(cwd or "").strip() or None,
                enabled=enabled,
                description=description.strip(),
            )
        clean_url = _validate_url(url)
        for k, v in headers.items():
            ck = k.strip()
            if not ck:
                continue
            if v == MASKED_SECRET_VALUE and previous and ck in previous.headers:
                clean_headers[ck] = previous.headers[ck]
            else:
                clean_headers[ck] = v
        return e.McpServerConfig(
            name=name,
            scope=scope,
            transport=transport,
            url=clean_url,
            headers=clean_headers,
            enabled=enabled,
            description=description.strip(),
        )

    def upsert_server(self, req: e.McpServerUpsertRequest) -> e.McpServerConfig:
        sname = _validate_server_name(req.name)
        cfg_path = self._config_file(req.scope, req.workspace_path)
        raw_map = self._read_raw_map(cfg_path)
        prev = _parse_entry(sname, raw_map.get(sname, {}), scope=req.scope, disabled=frozenset())
        merged = self._validate_and_merge(
            name=sname,
            scope=req.scope,
            transport=req.transport,
            command=req.command,
            args=req.args,
            env=req.env,
            cwd=req.cwd,
            url=req.url,
            headers=req.headers,
            enabled=req.enabled,
            description=req.description,
            previous=prev,
        )
        raw_map[sname] = _serialize_entry(merged)
        self._write_raw_map(cfg_path, raw_map)
        if req.project_id:
            self.set_server_enabled(req.project_id, sname, req.enabled)
        return _mask_server(merged)

    def delete_server(
        self, scope: e.McpScope, name: str, *, workspace_path: str | None = None
    ) -> None:
        sname = _validate_server_name(name)
        cfg_path = self._config_file(scope, workspace_path)
        raw_map = self._read_raw_map(cfg_path)
        if sname not in raw_map:
            raise DomainError(
                f"MCP server '{sname}' not found in '{scope}' scope.", 404, "MCP_SERVER_NOT_FOUND"
            )
        raw_map.pop(sname)
        self._write_raw_map(cfg_path, raw_map)
