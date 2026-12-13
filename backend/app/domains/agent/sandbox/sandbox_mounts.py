"""Virtual mount routing (/artifacts, /memories, /skills) & guarded local shell sandbox."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

from deepagents.backends import CompositeBackend, FilesystemBackend
from deepagents.backends import protocol as bp

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.sandbox.shell_guard import ShellAction
from backend.app.domains.agent.sandbox.skill_mount import ReadOnlySkillMount
from backend.app.domains.agent.sandbox.workspace_search import (
    PrunedFilesystemBackend,
    PrunedLocalShellSandbox,
)
from backend.app.shared import fs

_MAX_MEM_BYTES = 32 * 1024
_EMPTY_MEM_DIR = Path(tempfile.gettempdir()) / "agent-empty-memory"


def _shell_id(_self: object) -> str:
    cat = rc.RunContext.current_or_none()
    return f"local-shell:{cat.session_id if cat else 'unbound'}"


class _SandboxPlaceholder(bp.SandboxBackendProtocol):
    id = property(_shell_id)

    def execute(self, command: str, *, timeout: int | None = None) -> bp.ExecuteResponse:
        raise NotImplementedError("Execute via GuardedLocalShellSandbox")


class VirtualWorkspaceRouter(CompositeBackend):
    """Per-run CompositeBackend routing /, /artifacts/, /memories/project/, and /skills/."""

    def __init__(
        self, bundled_skills_dir: Path, *, global_skills_dir: Path | None = None,
        read_only_workspace: bool = False, default_placeholder: bp.BackendProtocol | None = None,
    ) -> None:
        self._read_only_workspace = read_only_workspace
        self._skill_mount = ReadOnlySkillMount(
            bundled_skills_dir, global_skills_dir=global_skills_dir
        )
        ph = bp.BackendProtocol()
        routes = {"/artifacts/": ph, "/memories/project/": ph, "/skills/": self._skill_mount}
        super().__init__(
            default=default_placeholder or ph, routes=routes, artifacts_root="/artifacts/"
        )

    def _default_backend(self, catalog: rc.RunCatalog) -> bp.BackendProtocol:
        return PrunedFilesystemBackend(root_dir=catalog.workspace_path, virtual_mode=True)

    def _comp(self, *, ensure_mem: bool = False) -> CompositeBackend:
        cat = rc.RunContext.current()
        mem_ready = ensure_mem or cat.project_memory_dir is None
        cache_key = (self._read_only_workspace, mem_ready)
        if (cached := cat.backend_cache.get(cache_key)) is not None:
            return cached
        cat.artifacts_dir.mkdir(parents=True, exist_ok=True)
        mem = cat.project_memory_dir or _EMPTY_MEM_DIR
        if mem_ready:
            mem.mkdir(parents=True, exist_ok=True)
        routes = {
            "/artifacts/": FilesystemBackend(root_dir=cat.artifacts_dir, virtual_mode=True),
            "/memories/project/": FilesystemBackend(root_dir=mem, virtual_mode=True),
            "/skills/": self._skill_mount,
        }
        comp = CompositeBackend(
            default=self._default_backend(cat), routes=routes, artifacts_root="/artifacts/"
        )
        cat.backend_cache[cache_key] = comp
        if mem_ready:
            cat.backend_cache.setdefault((self._read_only_workspace, False), comp)
        return comp

    def _prep_write(self, file_path: str, payload: str = "") -> tuple[str, str | None, bool]:
        norm = fs.normalize_virtual_path(file_path)
        is_mem = fs.has_virtual_prefix(norm, "memories/project")
        if fs.has_dotdot(norm):
            return norm, "Path traversal '..' is not allowed.", is_mem
        cat = rc.RunContext.current_or_none()
        if self._read_only_workspace or (cat is not None and cat.mode == "ask"):
            lbl = "Project memory" if is_mem else "Workspace"
            return norm, f"{lbl} is read-only in Ask mode.", is_mem
        if (
            fs.has_virtual_prefix(norm, "artifacts")
            and norm not in fs.CANONICAL_ARTIFACT_PATHS
            and not fs.is_framework_artifact_offload(norm)
        ):
            ws_lbl = str(cat.workspace_path) if cat is not None else "<workspace_path>"
            return (
                norm,
                "Only canonical workflow artifacts (/artifacts/implementation_plan.md, "
                "/artifacts/task.md, /artifacts/walkthrough.md) may be written under /artifacts/. "
                f"Save user/project files inside the workspace root '/' (Active Workspace Path: "
                f"{ws_lbl}) instead.",
                is_mem,
            )
        if is_mem:
            if norm.lower() == "/memories/project/skill-settings.json":
                return (
                    norm,
                    "Skill settings (/memories/project/skill-settings.json) are managed via the "
                    "Skills API/dialog and cannot be modified by the agent.",
                    is_mem,
                )
            if (cat or rc.RunContext.current()).project_memory_dir is None:
                return norm, "Project memory is not configured for this run.", is_mem
            if len(payload.encode("utf-8")) > _MAX_MEM_BYTES:
                return norm, f"Project memory exceeds maximum size of {_MAX_MEM_BYTES} bytes.", True
        return norm, None, is_mem

    def ls(self, path: str) -> bp.LsResult:
        return self._comp().ls(fs.normalize_virtual_path(path))

    def read(self, file_path: str, offset: int = 0, limit: int = 2000) -> bp.ReadResult:
        return self._comp().read(fs.normalize_virtual_path(file_path), offset=offset, limit=limit)

    def glob(self, pattern: str, path: str = "/") -> bp.GlobResult:
        return self._comp().glob(pattern, path=fs.normalize_virtual_path(path))

    def download_files(self, paths: list[str]) -> list[bp.FileDownloadResponse]:
        return self._comp().download_files([fs.normalize_virtual_path(p) for p in paths])

    def grep(
        self, pattern: str, path: str | None = None, glob: str | None = None,
        *, max_count: int | None = None,
    ) -> bp.GrepResult:
        norm = fs.normalize_virtual_path(path) if path is not None else None
        kw = {"max_count": max_count} if max_count is not None else {}
        return self._comp().grep(pattern, path=norm, glob=glob, **kw)

    def write(self, file_path: str, content: str) -> bp.WriteResult:
        norm, err, is_mem = self._prep_write(file_path, content)
        return (
            bp.WriteResult(error=err) if err else self._comp(ensure_mem=is_mem).write(norm, content)
        )

    def edit(
        self, file_path: str, old_string: str, new_string: str, replace_all: bool = False
    ) -> bp.EditResult:
        norm, err, is_mem = self._prep_write(file_path, new_string)
        return (
            bp.EditResult(error=err) if err
            else self._comp(ensure_mem=is_mem).edit(norm, old_string, new_string, replace_all)
        )

    def delete(self, file_path: str) -> bp.DeleteResult:
        norm, err, _ = self._prep_write(file_path)
        return bp.DeleteResult(error=err) if err else self._comp().delete(norm)

    def upload_files(self, files: list[tuple[str, bytes]]) -> list[bp.FileUploadResponse]:
        blocked, allowed = [], []
        for p, c in files:
            norm, err, _ = self._prep_write(p)
            if err:
                blocked.append(bp.FileUploadResponse(path=norm, error="permission_denied"))
            else:
                allowed.append((norm, c))
        if not allowed:
            return blocked
        needs_mem = any(fs.has_virtual_prefix(p, "memories/project") for p, _ in allowed)
        return blocked + self._comp(ensure_mem=needs_mem).upload_files(allowed)

    als, aread, awrite = bp.BackendProtocol.als, bp.BackendProtocol.aread, bp.BackendProtocol.awrite
    aedit, adelete = bp.BackendProtocol.aedit, bp.BackendProtocol.adelete
    aglob, agrep = bp.BackendProtocol.aglob, bp.BackendProtocol.agrep
    aupload_files = bp.BackendProtocol.aupload_files
    adownload_files = bp.BackendProtocol.adownload_files


class GuardedLocalShellSandbox(VirtualWorkspaceRouter, bp.SandboxBackendProtocol):
    """VirtualWorkspaceRouter extended with ShellGuard-enforced local shell execution."""

    id = property(_shell_id)

    def __init__(self, bundled_skills_dir: Path, *, global_skills_dir: Path | None = None) -> None:
        super().__init__(
            bundled_skills_dir, global_skills_dir=global_skills_dir,
            default_placeholder=_SandboxPlaceholder(),
        )

    def _default_backend(self, catalog: rc.RunCatalog) -> bp.BackendProtocol:
        path_val = os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin")
        local_bin = str(Path.home() / ".local" / "bin")
        if local_bin not in path_val.split(":"):
            path_val = f"{local_bin}:{path_val}"
        env = {
            "PATH": path_val, "HOME": os.environ.get("HOME", ""),
            "LANG": os.environ.get("LANG", "C.UTF-8"),
        }
        return PrunedLocalShellSandbox(
            root_dir=catalog.workspace_path, virtual_mode=True, timeout=120,
            max_output_bytes=100_000, env=env, inherit_env=False,
        )

    def execute(self, command: str, *, timeout: int | None = None) -> bp.ExecuteResponse:
        cat = rc.RunContext.current()
        verdict = cat.shell_guard.evaluate(command, cat.mode)
        if verdict.action == ShellAction.BLOCK:
            return bp.ExecuteResponse(output=f"Command blocked: {verdict.reason}", exit_code=126)
        res = self._comp().execute(command, timeout=timeout)
        out = cat.shell_guard.scrub_output(res.output, extra_secrets=cat.secret_values)
        return bp.ExecuteResponse(output=out, exit_code=res.exit_code, truncated=res.truncated)

    async def aexecute(self, command: str, *, timeout: int | None = None) -> bp.ExecuteResponse:
        cat = rc.RunContext.current()
        verdict = cat.shell_guard.evaluate(command, cat.mode)
        if verdict.action == ShellAction.BLOCK:
            return bp.ExecuteResponse(output=f"Command blocked: {verdict.reason}", exit_code=126)
        res = await self._comp().aexecute(command, timeout=timeout)
        out = cat.shell_guard.scrub_output(res.output, extra_secrets=cat.secret_values)
        return bp.ExecuteResponse(output=out, exit_code=res.exit_code, truncated=res.truncated)
