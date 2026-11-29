"""Read-only `/skills/<name>/...` backend isolating bundled, global, and workspace skills."""

from __future__ import annotations

import asyncio
from pathlib import Path, PurePosixPath

from deepagents.backends.protocol import (
    BackendProtocol,
    DeleteResult,
    EditResult,
    FileDownloadResponse,
    FileInfo,
    FileUploadResponse,
    GlobResult,
    GrepMatch,
    GrepResult,
    LsResult,
    ReadResult,
    WriteResult,
)
from deepagents.backends.utils import create_file_data, slice_read_response

from backend.app.domains.agent.run_context import RunContext

_READ_ONLY_ERROR = "Skills directory (/skills/) is read-only."
_MAX_SKILL_READ_BYTES = 10 * 1024 * 1024


def _is_confined_regular_file(candidate: Path, allowed_root: Path) -> bool:
    if candidate.is_symlink():
        return False
    try:
        resolved = candidate.resolve()
        resolved.relative_to(allowed_root)
        st = resolved.stat()
    except (OSError, ValueError):
        return False
    return resolved.is_file() and st.st_size <= _MAX_SKILL_READ_BYTES


class SkillFiles(BackendProtocol):
    """Read-only virtual backend serving bundled, global, and workspace skill trees."""

    def __init__(
        self,
        bundled_skills_dir: Path,
        *,
        global_skills_dir: Path | None = None,
    ) -> None:
        self._bundled_skills_dir = bundled_skills_dir.resolve()
        self._global_skills_dir = global_skills_dir.resolve() if global_skills_dir else None

    def _skill_roots(self) -> list[tuple[Path, Path]]:
        """Return `(root_dir, confinement_boundary)` pairs in override precedence order."""
        roots: list[tuple[Path, Path]] = []
        if self._bundled_skills_dir.is_dir():
            roots.append((self._bundled_skills_dir, self._bundled_skills_dir))
        if (
            self._global_skills_dir is not None
            and self._global_skills_dir.is_dir()
            and self._global_skills_dir != self._bundled_skills_dir
        ):
            roots.append((self._global_skills_dir, self._global_skills_dir))
        catalog = RunContext.current_or_none()
        if catalog is not None:
            ws_root = catalog.workspace_path.resolve()
            # Match SkillStore precedence (.claude/skills overridden by .agents/skills)
            for candidate in (
                ws_root / ".claude" / "skills",
                ws_root / ".agents" / "skills",
                *catalog.extra_skills_dirs,
            ):
                if candidate.is_symlink():
                    continue
                try:
                    resolved = candidate.resolve()
                    boundary = ws_root if candidate.is_relative_to(ws_root) else resolved
                    resolved.relative_to(boundary)
                except (OSError, ValueError):
                    continue
                if resolved.is_dir() and all(r != resolved for r, _ in roots):
                    roots.append((resolved, boundary))
        return roots

    def _collect_skills(self) -> dict[str, Path]:
        """Map skill_name -> resolved skill directory confined inside its boundary."""
        discovered: dict[str, Path] = {}
        for root, boundary in self._skill_roots():
            try:
                children = sorted(root.iterdir())
            except OSError:
                continue
            for entry in children:
                if entry.is_symlink():
                    continue
                try:
                    resolved_entry = entry.resolve()
                    resolved_entry.relative_to(boundary)
                except (OSError, ValueError):
                    continue
                skill_md = resolved_entry / "SKILL.md"
                if resolved_entry.is_dir() and _is_confined_regular_file(skill_md, resolved_entry):
                    discovered[entry.name] = resolved_entry
        return discovered

    def _resolve_virtual_path(self, path: str) -> tuple[Path, Path] | None:
        normalized = PurePosixPath("/" + path.lstrip("/"))
        parts = [p for p in normalized.parts if p != "/"]
        if parts and parts[0] == "skills":
            parts = parts[1:]
        if not parts or ".." in parts:
            return None
        skills = self._collect_skills()
        skill_dir = skills.get(parts[0])
        if skill_dir is None:
            return None
        cur = skill_dir
        for seg in parts[1:]:
            cur = cur / seg
            if cur.is_symlink():
                return None
        try:
            target = cur.resolve()
            target.relative_to(skill_dir)
        except (OSError, ValueError):
            return None
        return target, skill_dir

    def ls(self, path: str) -> LsResult:
        normalized = "/" + path.strip("/")
        if normalized in {"/", "/skills"}:
            skills = self._collect_skills()
            entries: list[FileInfo] = [
                {"path": f"/{name}", "is_dir": True} for name in sorted(skills)
            ]
            return LsResult(entries=entries)

        resolved_pair = self._resolve_virtual_path(path)
        if resolved_pair is None:
            return LsResult(entries=[])
        resolved, skill_dir = resolved_pair
        if not resolved.exists() or not resolved.is_dir():
            return LsResult(entries=[])

        entries = []
        for item in sorted(resolved.iterdir()):
            if item.is_symlink():
                continue
            try:
                item_res = item.resolve()
                item_res.relative_to(skill_dir)
                is_dir = item_res.is_dir()
                size = item_res.stat().st_size if item_res.is_file() else 0
            except (OSError, ValueError):
                continue
            rel_prefix = normalized.rstrip("/")
            entries.append({"path": f"{rel_prefix}/{item.name}", "is_dir": is_dir, "size": size})
        return LsResult(entries=entries)

    async def als(self, path: str) -> LsResult:
        return await asyncio.to_thread(self.ls, path)

    def read(self, file_path: str, offset: int = 0, limit: int = 2000) -> ReadResult:
        resolved_pair = self._resolve_virtual_path(file_path)
        if resolved_pair is None:
            return ReadResult(error=f"File '{file_path}' not found")
        resolved, skill_dir = resolved_pair
        if not _is_confined_regular_file(resolved, skill_dir):
            return ReadResult(error=f"File '{file_path}' not found")
        try:
            text = resolved.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            return ReadResult(error=f"Failed to read '{file_path}': {exc}")
        return slice_read_response(create_file_data(text), offset, limit)

    async def aread(self, file_path: str, offset: int = 0, limit: int = 2000) -> ReadResult:
        return await asyncio.to_thread(self.read, file_path, offset, limit)

    def download_files(self, paths: list[str]) -> list[FileDownloadResponse]:
        responses: list[FileDownloadResponse] = []
        for path in paths:
            resolved_pair = self._resolve_virtual_path(path)
            if resolved_pair is None:
                responses.append(FileDownloadResponse(path=path, error="file_not_found"))
                continue
            resolved, skill_dir = resolved_pair
            if not _is_confined_regular_file(resolved, skill_dir):
                responses.append(FileDownloadResponse(path=path, error="file_not_found"))
                continue
            try:
                responses.append(FileDownloadResponse(path=path, content=resolved.read_bytes()))
            except OSError:
                responses.append(FileDownloadResponse(path=path, error="file_not_found"))
        return responses

    async def adownload_files(self, paths: list[str]) -> list[FileDownloadResponse]:
        return await asyncio.to_thread(self.download_files, paths)

    def glob(self, pattern: str, path: str = "/") -> GlobResult:
        skills = self._collect_skills()
        matches: list[FileInfo] = []
        clean_pat = pattern.lstrip("/")
        for skill_name, skill_dir in sorted(skills.items()):
            for candidate in sorted(skill_dir.rglob("*")):
                if not _is_confined_regular_file(candidate, skill_dir):
                    continue
                rel = f"{skill_name}/{candidate.relative_to(skill_dir).as_posix()}"
                if PurePosixPath(rel).match(clean_pat) or clean_pat in {"*", "**", "**/*"}:
                    matches.append(
                        {"path": f"/{rel}", "is_dir": False, "size": candidate.stat().st_size}
                    )
        return GlobResult(matches=matches)

    async def aglob(self, pattern: str, path: str = "/") -> GlobResult:
        return await asyncio.to_thread(self.glob, pattern, path)

    def grep(
        self,
        pattern: str,
        path: str | None = None,
        glob: str | None = None,
    ) -> GrepResult:
        del path
        glob_pat = glob.lstrip("/") if glob else "*.md"
        matches: list[GrepMatch] = []
        for skill_name, skill_dir in sorted(self._collect_skills().items()):
            for candidate in sorted(skill_dir.rglob("*")):
                if not _is_confined_regular_file(candidate, skill_dir):
                    continue
                rel_in_skill = candidate.relative_to(skill_dir).as_posix()
                if not PurePosixPath(rel_in_skill).match(glob_pat):
                    continue
                try:
                    content = candidate.read_text(encoding="utf-8", errors="replace")
                except OSError:
                    continue
                for line_no, line in enumerate(content.splitlines(), start=1):
                    if pattern in line:
                        rel = f"/{skill_name}/{rel_in_skill}"
                        matches.append({"path": rel, "line": line_no, "text": line})
        return GrepResult(matches=matches)

    async def agrep(
        self,
        pattern: str,
        path: str | None = None,
        glob: str | None = None,
    ) -> GrepResult:
        return await asyncio.to_thread(self.grep, pattern, path, glob)

    def write(self, file_path: str, content: str) -> WriteResult:
        del file_path, content
        return WriteResult(error=_READ_ONLY_ERROR)

    async def awrite(self, file_path: str, content: str) -> WriteResult:
        del file_path, content
        return WriteResult(error=_READ_ONLY_ERROR)

    def edit(
        self,
        file_path: str,
        old_string: str,
        new_string: str,
        replace_all: bool = False,
    ) -> EditResult:
        del file_path, old_string, new_string, replace_all
        return EditResult(error=_READ_ONLY_ERROR)

    async def aedit(
        self,
        file_path: str,
        old_string: str,
        new_string: str,
        replace_all: bool = False,
    ) -> EditResult:
        del file_path, old_string, new_string, replace_all
        return EditResult(error=_READ_ONLY_ERROR)

    def delete(self, file_path: str) -> DeleteResult:
        del file_path
        return DeleteResult(error=_READ_ONLY_ERROR)

    async def adelete(self, file_path: str) -> DeleteResult:
        del file_path
        return DeleteResult(error=_READ_ONLY_ERROR)

    def upload_files(self, files: list[tuple[str, bytes]]) -> list[FileUploadResponse]:
        return [FileUploadResponse(path=p, error="permission_denied") for p, _ in files]

    async def aupload_files(self, files: list[tuple[str, bytes]]) -> list[FileUploadResponse]:
        return self.upload_files(files)
