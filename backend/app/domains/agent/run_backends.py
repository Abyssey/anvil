"""Mode-scoped DynamicRunBackend and DynamicGuardedShellBackend for DeepAgents."""

from __future__ import annotations

import os
import posixpath
from pathlib import Path, PurePosixPath

from deepagents.backends import CompositeBackend, FilesystemBackend, LocalShellBackend
from deepagents.backends.protocol import (
    BackendProtocol,
    DeleteResult,
    EditResult,
    ExecuteResponse,
    FileDownloadResponse,
    FileUploadResponse,
    GlobResult,
    GrepResult,
    LsResult,
    ReadResult,
    SandboxBackendProtocol,
    WriteResult,
)

from backend.app.domains.agent.run_context import RunCatalog, RunContext
from backend.app.domains.agent.shell_guard import ShellAction
from backend.app.domains.agent.skill_backend import SkillFiles


def _safe_shell_env() -> dict[str, str]:
    path_val = os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin")
    local_bin = str(Path.home() / ".local" / "bin")
    if local_bin not in path_val.split(":"):
        path_val = f"{local_bin}:{path_val}"
    return {
        "PATH": path_val,
        "HOME": os.environ.get("HOME", ""),
        "LANG": os.environ.get("LANG", "C.UTF-8"),
    }


_MAX_PROJECT_MEMORY_BYTES = 32 * 1024


def _has_dotdot_segment(path: str) -> bool:
    raw = path.strip().replace("\\", "/")
    return ".." in PurePosixPath(raw).parts


def _normalize_virtual_path(path: str) -> str:
    raw = path.strip().replace("\\", "/")
    if _has_dotdot_segment(raw):
        return raw
    norm = posixpath.normpath("/" + raw.lstrip("/"))
    if norm in {"", ".", "//"}:
        return "/"
    return "/" + norm.lstrip("/")


def _is_artifacts_path(path: str) -> bool:
    clean = _normalize_virtual_path(path)
    return clean == "/artifacts" or clean.startswith("/artifacts/")


def _is_project_memory_path(path: str) -> bool:
    clean = _normalize_virtual_path(path)
    return clean == "/memories/project" or clean.startswith("/memories/project/")


class _UnavailableMemoryBackend(BackendProtocol):
    """Fallback route when no project memory directory is bound in RunContext."""

    _ERR = "Project memory is not configured for this run."

    def ls(self, path: str) -> LsResult:
        del path
        return LsResult(entries=[])

    async def als(self, path: str) -> LsResult:
        return self.ls(path)

    def read(self, file_path: str, offset: int = 0, limit: int = 2000) -> ReadResult:
        del offset, limit
        return ReadResult(error=f"File '{file_path}' not found")

    async def aread(self, file_path: str, offset: int = 0, limit: int = 2000) -> ReadResult:
        return self.read(file_path, offset=offset, limit=limit)

    def write(self, file_path: str, content: str) -> WriteResult:
        del file_path, content
        return WriteResult(error=self._ERR)

    async def awrite(self, file_path: str, content: str) -> WriteResult:
        return self.write(file_path, content)

    def edit(
        self,
        file_path: str,
        old_string: str,
        new_string: str,
        replace_all: bool = False,
    ) -> EditResult:
        del file_path, old_string, new_string, replace_all
        return EditResult(error=self._ERR)

    async def aedit(
        self,
        file_path: str,
        old_string: str,
        new_string: str,
        replace_all: bool = False,
    ) -> EditResult:
        return self.edit(file_path, old_string, new_string, replace_all=replace_all)

    def delete(self, file_path: str) -> DeleteResult:
        del file_path
        return DeleteResult(error=self._ERR)

    async def adelete(self, file_path: str) -> DeleteResult:
        return self.delete(file_path)

    def glob(self, pattern: str, path: str = "/") -> GlobResult:
        del pattern, path
        return GlobResult(matches=[])

    async def aglob(self, pattern: str, path: str = "/") -> GlobResult:
        return self.glob(pattern, path=path)

    def grep(
        self,
        pattern: str,
        path: str | None = None,
        glob: str | None = None,
    ) -> GrepResult:
        del pattern, path, glob
        return GrepResult(matches=[])

    async def agrep(
        self,
        pattern: str,
        path: str | None = None,
        glob: str | None = None,
    ) -> GrepResult:
        return self.grep(pattern, path=path, glob=glob)

    def upload_files(self, files: list[tuple[str, bytes]]) -> list[FileUploadResponse]:
        return [FileUploadResponse(path=p, error="permission_denied") for p, _ in files]

    async def aupload_files(self, files: list[tuple[str, bytes]]) -> list[FileUploadResponse]:
        return self.upload_files(files)

    def download_files(self, paths: list[str]) -> list[FileDownloadResponse]:
        return [FileDownloadResponse(path=p, error="file_not_found") for p in paths]

    async def adownload_files(self, paths: list[str]) -> list[FileDownloadResponse]:
        return self.download_files(paths)


class _DynamicRoutePlaceholder(BackendProtocol):
    """Lightweight placeholder registered on CompositeBackend.routes for capability inspection."""


class _DynamicSandboxPlaceholder(SandboxBackendProtocol):
    """Sandbox placeholder registered as CompositeBackend.default in coding modes."""

    @property
    def id(self) -> str:
        catalog = RunContext.current_or_none()
        return f"local-shell:{catalog.session_id if catalog else 'unbound'}"

    def execute(self, command: str, *, timeout: int | None = None) -> ExecuteResponse:
        raise NotImplementedError("Execute via DynamicGuardedShellBackend")

    async def aexecute(self, command: str, *, timeout: int | None = None) -> ExecuteResponse:
        raise NotImplementedError("Execute via DynamicGuardedShellBackend")


class DynamicRunBackend(CompositeBackend):
    """Routes file calls to the RunContext-bound CompositeBackend for the active session."""

    def __init__(
        self,
        bundled_skills_dir: Path,
        *,
        global_skills_dir: Path | None = None,
        read_only_workspace: bool = False,
        default_placeholder: BackendProtocol | None = None,
    ) -> None:
        self._bundled_skills_dir = bundled_skills_dir
        self._global_skills_dir = global_skills_dir
        self._read_only_workspace = read_only_workspace
        self._skill_files = SkillFiles(bundled_skills_dir, global_skills_dir=global_skills_dir)
        super().__init__(
            default=default_placeholder or _DynamicRoutePlaceholder(),
            routes={
                "/artifacts/": _DynamicRoutePlaceholder(),
                "/memories/project/": _DynamicRoutePlaceholder(),
                "/skills/": self._skill_files,
            },
            artifacts_root="/artifacts/",
        )

    def _catalog(self) -> RunCatalog:
        return RunContext.current()

    def _default_backend(self, catalog: RunCatalog) -> BackendProtocol:
        return FilesystemBackend(root_dir=catalog.workspace_path, virtual_mode=True)

    def _composite(self, *, ensure_memory_dir: bool = False) -> tuple[RunCatalog, CompositeBackend]:
        catalog = self._catalog()
        catalog.artifacts_dir.mkdir(parents=True, exist_ok=True)
        memory_backend: BackendProtocol
        if catalog.project_memory_dir is not None:
            if ensure_memory_dir:
                catalog.project_memory_dir.mkdir(parents=True, exist_ok=True)
            memory_backend = FilesystemBackend(
                root_dir=catalog.project_memory_dir,
                virtual_mode=True,
            )
        else:
            memory_backend = _UnavailableMemoryBackend()

        composite = CompositeBackend(
            default=self._default_backend(catalog),
            routes={
                "/artifacts/": FilesystemBackend(root_dir=catalog.artifacts_dir, virtual_mode=True),
                "/memories/project/": memory_backend,
                "/skills/": self._skill_files,
            },
            artifacts_root="/artifacts/",
        )
        return catalog, composite

    def _read_only_write_error(self, file_path: str) -> str | None:
        if _has_dotdot_segment(file_path):
            return "Path traversal '..' is not allowed."
        if not self._read_only_workspace or _is_artifacts_path(file_path):
            return None
        if _is_project_memory_path(file_path):
            return "Project memory is read-only in Ask mode."
        return "Workspace is read-only in Ask mode."

    def ls(self, path: str) -> LsResult:
        norm = _normalize_virtual_path(path)
        _, comp = self._composite()
        return comp.ls(norm)

    async def als(self, path: str) -> LsResult:
        norm = _normalize_virtual_path(path)
        _, comp = self._composite()
        return await comp.als(norm)

    def read(self, file_path: str, offset: int = 0, limit: int = 2000) -> ReadResult:
        norm = _normalize_virtual_path(file_path)
        _, comp = self._composite()
        return comp.read(norm, offset=offset, limit=limit)

    async def aread(self, file_path: str, offset: int = 0, limit: int = 2000) -> ReadResult:
        norm = _normalize_virtual_path(file_path)
        _, comp = self._composite()
        return await comp.aread(norm, offset=offset, limit=limit)

    def write(self, file_path: str, content: str) -> WriteResult:
        norm = _normalize_virtual_path(file_path)
        if err := self._read_only_write_error(norm):
            return WriteResult(error=err)
        if (
            _is_project_memory_path(norm)
            and len(content.encode("utf-8")) > _MAX_PROJECT_MEMORY_BYTES
        ):
            return WriteResult(
                error=f"Project memory exceeds maximum size of {_MAX_PROJECT_MEMORY_BYTES} bytes."
            )
        _, comp = self._composite(ensure_memory_dir=_is_project_memory_path(norm))
        return comp.write(norm, content)

    async def awrite(self, file_path: str, content: str) -> WriteResult:
        norm = _normalize_virtual_path(file_path)
        if err := self._read_only_write_error(norm):
            return WriteResult(error=err)
        if (
            _is_project_memory_path(norm)
            and len(content.encode("utf-8")) > _MAX_PROJECT_MEMORY_BYTES
        ):
            return WriteResult(
                error=f"Project memory exceeds maximum size of {_MAX_PROJECT_MEMORY_BYTES} bytes."
            )
        _, comp = self._composite(ensure_memory_dir=_is_project_memory_path(norm))
        return await comp.awrite(norm, content)

    def edit(
        self,
        file_path: str,
        old_string: str,
        new_string: str,
        replace_all: bool = False,
    ) -> EditResult:
        norm = _normalize_virtual_path(file_path)
        if err := self._read_only_write_error(norm):
            return EditResult(error=err)
        if (
            _is_project_memory_path(norm)
            and len(new_string.encode("utf-8")) > _MAX_PROJECT_MEMORY_BYTES
        ):
            return EditResult(
                error=f"Project memory exceeds maximum size of {_MAX_PROJECT_MEMORY_BYTES} bytes."
            )
        _, comp = self._composite(ensure_memory_dir=_is_project_memory_path(norm))
        return comp.edit(norm, old_string, new_string, replace_all=replace_all)

    async def aedit(
        self,
        file_path: str,
        old_string: str,
        new_string: str,
        replace_all: bool = False,
    ) -> EditResult:
        norm = _normalize_virtual_path(file_path)
        if err := self._read_only_write_error(norm):
            return EditResult(error=err)
        if (
            _is_project_memory_path(norm)
            and len(new_string.encode("utf-8")) > _MAX_PROJECT_MEMORY_BYTES
        ):
            return EditResult(
                error=f"Project memory exceeds maximum size of {_MAX_PROJECT_MEMORY_BYTES} bytes."
            )
        _, comp = self._composite(ensure_memory_dir=_is_project_memory_path(norm))
        return await comp.aedit(norm, old_string, new_string, replace_all=replace_all)

    def delete(self, file_path: str) -> DeleteResult:
        norm = _normalize_virtual_path(file_path)
        if err := self._read_only_write_error(norm):
            return DeleteResult(error=err)
        _, comp = self._composite()
        return comp.delete(norm)

    async def adelete(self, file_path: str) -> DeleteResult:
        norm = _normalize_virtual_path(file_path)
        if err := self._read_only_write_error(norm):
            return DeleteResult(error=err)
        _, comp = self._composite()
        return await comp.adelete(norm)

    def glob(self, pattern: str, path: str = "/") -> GlobResult:
        norm = _normalize_virtual_path(path)
        _, comp = self._composite()
        return comp.glob(pattern, path=norm)

    async def aglob(self, pattern: str, path: str = "/") -> GlobResult:
        norm = _normalize_virtual_path(path)
        _, comp = self._composite()
        return await comp.aglob(pattern, path=norm)

    def grep(
        self,
        pattern: str,
        path: str | None = None,
        glob: str | None = None,
    ) -> GrepResult:
        norm = _normalize_virtual_path(path) if path is not None else None
        _, comp = self._composite()
        return comp.grep(pattern, path=norm, glob=glob)

    async def agrep(
        self,
        pattern: str,
        path: str | None = None,
        glob: str | None = None,
    ) -> GrepResult:
        norm = _normalize_virtual_path(path) if path is not None else None
        _, comp = self._composite()
        return await comp.agrep(pattern, path=norm, glob=glob)

    def upload_files(self, files: list[tuple[str, bytes]]) -> list[FileUploadResponse]:
        normalized_files = [(_normalize_virtual_path(p), content) for p, content in files]
        if self._read_only_workspace:
            blocked: list[FileUploadResponse] = []
            allowed: list[tuple[str, bytes]] = []
            for p, content in normalized_files:
                if not _has_dotdot_segment(p) and _is_artifacts_path(p):
                    allowed.append((p, content))
                else:
                    blocked.append(FileUploadResponse(path=p, error="permission_denied"))
            if not allowed:
                return blocked
            _, comp = self._composite()
            return blocked + comp.upload_files(allowed)
        needs_mem = any(_is_project_memory_path(p) for p, _ in normalized_files)
        _, comp = self._composite(ensure_memory_dir=needs_mem)
        return comp.upload_files(normalized_files)

    async def aupload_files(self, files: list[tuple[str, bytes]]) -> list[FileUploadResponse]:
        normalized_files = [(_normalize_virtual_path(p), content) for p, content in files]
        if self._read_only_workspace:
            blocked: list[FileUploadResponse] = []
            allowed: list[tuple[str, bytes]] = []
            for p, content in normalized_files:
                if not _has_dotdot_segment(p) and _is_artifacts_path(p):
                    allowed.append((p, content))
                else:
                    blocked.append(FileUploadResponse(path=p, error="permission_denied"))
            if not allowed:
                return blocked
            _, comp = self._composite()
            return blocked + await comp.aupload_files(allowed)
        needs_mem = any(_is_project_memory_path(p) for p, _ in normalized_files)
        _, comp = self._composite(ensure_memory_dir=needs_mem)
        return await comp.aupload_files(normalized_files)

    def download_files(self, paths: list[str]) -> list[FileDownloadResponse]:
        norm_paths = [_normalize_virtual_path(p) for p in paths]
        _, comp = self._composite()
        return comp.download_files(norm_paths)

    async def adownload_files(self, paths: list[str]) -> list[FileDownloadResponse]:
        norm_paths = [_normalize_virtual_path(p) for p in paths]
        _, comp = self._composite()
        return await comp.adownload_files(norm_paths)


class DynamicGuardedShellBackend(DynamicRunBackend, SandboxBackendProtocol):
    """Coding-mode backend adding ShellGuard-enforced LocalShellBackend execution."""

    def __init__(
        self,
        bundled_skills_dir: Path,
        *,
        global_skills_dir: Path | None = None,
    ) -> None:
        super().__init__(
            bundled_skills_dir,
            global_skills_dir=global_skills_dir,
            read_only_workspace=False,
            default_placeholder=_DynamicSandboxPlaceholder(),
        )

    @property
    def id(self) -> str:
        catalog = RunContext.current_or_none()
        return f"local-shell:{catalog.session_id if catalog else 'unbound'}"

    def _default_backend(self, catalog: RunCatalog) -> BackendProtocol:
        return LocalShellBackend(
            root_dir=catalog.workspace_path,
            virtual_mode=True,
            timeout=120,
            max_output_bytes=100_000,
            env=_safe_shell_env(),
            inherit_env=False,
        )

    def execute(self, command: str, *, timeout: int | None = None) -> ExecuteResponse:
        catalog, comp = self._composite()
        verdict = catalog.shell_guard.evaluate(command, catalog.mode)
        if verdict.action == ShellAction.BLOCK:
            return ExecuteResponse(output=f"Command blocked: {verdict.reason}", exit_code=126)
        res = comp.execute(command, timeout=timeout)
        cleaned = catalog.shell_guard.scrub_output(res.output, extra_secrets=catalog.secret_values)
        return ExecuteResponse(
            output=cleaned,
            exit_code=res.exit_code,
            truncated=res.truncated,
        )

    async def aexecute(self, command: str, *, timeout: int | None = None) -> ExecuteResponse:
        catalog, comp = self._composite()
        verdict = catalog.shell_guard.evaluate(command, catalog.mode)
        if verdict.action == ShellAction.BLOCK:
            return ExecuteResponse(output=f"Command blocked: {verdict.reason}", exit_code=126)
        res = await comp.aexecute(command, timeout=timeout)
        cleaned = catalog.shell_guard.scrub_output(res.output, extra_secrets=catalog.secret_values)
        return ExecuteResponse(
            output=cleaned,
            exit_code=res.exit_code,
            truncated=res.truncated,
        )
