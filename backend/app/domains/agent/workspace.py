"""WorkspaceInspector: directory tree, confined file preview, and git diff hunks."""

from __future__ import annotations

import asyncio
from pathlib import Path

from pydantic import BaseModel, Field

from backend.app.domains.agent.git_utils import run_git
from backend.app.domains.agent.middleware.memory import PROJECT_MEMORY_SYSTEM_PROMPT
from backend.app.domains.agent.middleware.run_prompt import (
    BASE_AGENT_GUIDANCE,
    MODE_PROMPTS,
    build_assembled_system_prompt,
)
from backend.app.domains.agent.shell_guard import ShellGuard
from backend.app.domains.agent.subagents import SUBAGENT_PROMPTS
from backend.app.domains.artifacts.entities import DiffHunk, FileDiff
from backend.app.domains.artifacts.walkthrough_diff import parse_unified_diff
from backend.app.shared.errors import DomainError, InvalidWorkspaceError, PathEscapeError

_IGNORED_NAMES = frozenset(
    {".git", "node_modules", ".venv", "__pycache__", "dist", ".data", ".pytest_cache"}
)
_MAX_FILE_PREVIEW_BYTES = 200_000


class WorkspaceInfo(BaseModel):
    path: str
    name: str
    is_git_repo: bool
    branch: str = ""


class TreeNode(BaseModel):
    name: str
    path: str
    is_dir: bool
    size: int = 0
    children: list[TreeNode] = Field(default_factory=list)


class FilePreview(BaseModel):
    path: str
    content: str
    is_binary: bool = False
    truncated: bool = False
    size: int = 0


class WorkspaceDiffResponse(BaseModel):
    workspace_path: str
    branch: str = ""
    git_head: str = ""
    files: list[FileDiff] = Field(default_factory=list)


class DirectoryEntry(BaseModel):
    name: str
    path: str
    is_git_repo: bool = False


class DirectoryBrowseResponse(BaseModel):
    current_path: str
    parent_path: str | None = None
    is_git_repo: bool = False
    branch: str = ""
    directories: list[DirectoryEntry] = Field(default_factory=list)


class PromptPreviewResponse(BaseModel):
    workspace_path: str
    mode: str
    base_guidance: str
    mode_prompt: str
    assembled_system_prompt: str
    repo_agents_md: str = ""
    memory_template: str
    subagent_prompts: dict[str, str] = Field(default_factory=dict)


class WorkspaceInspector:
    """Inspects local repositories safely within canonical workspace boundaries."""

    async def validate_workspace(self, workspace_path: str) -> WorkspaceInfo:
        root = self._resolve_root(workspace_path)
        branch = await run_git(root, "rev-parse", "--abbrev-ref", "HEAD")
        is_git = (root / ".git").exists() or bool(
            await run_git(root, "rev-parse", "--is-inside-work-tree")
        )
        return WorkspaceInfo(
            path=str(root),
            name=root.name or str(root),
            is_git_repo=is_git,
            branch=branch if is_git else "",
        )

    async def browse_directories(
        self,
        workspace_path: str | None = None,
    ) -> DirectoryBrowseResponse:
        target = self._resolve_root(workspace_path) if workspace_path else Path.home().resolve()
        info = await self.validate_workspace(str(target))
        directories = await asyncio.to_thread(self._list_child_dirs, target)
        parent = str(target.parent) if target.parent != target else None
        return DirectoryBrowseResponse(
            current_path=str(target),
            parent_path=parent,
            is_git_repo=info.is_git_repo,
            branch=info.branch,
            directories=directories,
        )

    async def create_directory(self, parent_path: str, name: str) -> WorkspaceInfo:
        """Create a single child directory inside `parent_path` and return its WorkspaceInfo."""
        parent = self._resolve_root(parent_path)
        clean_name = name.strip()
        if (
            not clean_name
            or clean_name in {".", ".."}
            or "/" in clean_name
            or "\\" in clean_name
            or "\x00" in clean_name
        ):
            raise DomainError(
                "Folder name must be a single valid directory name without path separators.",
                status_code=400,
                code="INVALID_DIRECTORY_NAME",
            )
        target = (parent / clean_name).resolve()
        try:
            target.relative_to(parent)
        except ValueError as exc:
            raise PathEscapeError(name) from exc
        if target == parent:
            raise DomainError(
                "Folder name must not resolve to the parent directory.",
                status_code=400,
                code="INVALID_DIRECTORY_NAME",
            )
        if target.exists() and not target.is_dir():
            raise DomainError(
                f"A non-directory file already exists at '{target}'.",
                status_code=409,
                code="PATH_CONFLICT",
            )
        try:
            await asyncio.to_thread(target.mkdir, parents=False, exist_ok=True)
        except OSError as exc:
            raise DomainError(
                f"Unable to create directory '{clean_name}': {exc}",
                status_code=400,
                code="DIRECTORY_CREATE_FAILED",
            ) from exc
        return await self.validate_workspace(str(target))

    async def save_trace_report(
        self,
        workspace_path: str,
        rel_path: str,
        content: str,
    ) -> str:
        """Write a secret-scrubbed Markdown trace report safely inside `workspace_path`."""
        root = self._resolve_root(workspace_path)
        clean_rel = rel_path.strip().replace("\\", "/").lstrip("/")
        if ".." in Path(clean_rel).parts:
            raise PathEscapeError(rel_path)
        if not clean_rel or not clean_rel.lower().endswith(".md"):
            raise DomainError(
                "Trace report path must be a relative '.md' file inside the workspace.",
                status_code=400,
                code="INVALID_REPORT_PATH",
            )
        lexical_target = root / clean_rel
        cur = lexical_target
        while cur != root and root in cur.parents:
            if cur.is_symlink():
                raise PathEscapeError(rel_path)
            cur = cur.parent

        target = lexical_target.resolve()
        try:
            norm_rel = target.relative_to(root).as_posix()
        except ValueError as exc:
            raise PathEscapeError(rel_path) from exc

        if target == root or target.is_dir() or not norm_rel.lower().endswith(".md"):
            raise DomainError(
                "Trace report path must point to a Markdown file, not a directory.",
                status_code=400,
                code="INVALID_REPORT_PATH",
            )
        if (
            norm_rel == ".git"
            or norm_rel.startswith(".git/")
            or ShellGuard.is_verifier_rule_path(norm_rel)
        ):
            raise DomainError(
                f"Overwriting governance or check file '{norm_rel}' is forbidden.",
                status_code=403,
                code="GOVERNANCE_PATH_PROTECTED",
            )
        scrubbed = ShellGuard().scrub_output(content)

        def _write_report() -> None:
            import os
            import uuid

            target.parent.mkdir(parents=True, exist_ok=True)
            tmp_path = target.parent / f".{target.name}.{uuid.uuid4().hex[:8]}.tmp"
            try:
                tmp_path.write_text(scrubbed, encoding="utf-8")
                os.replace(tmp_path, target)
            finally:
                if tmp_path.exists():
                    tmp_path.unlink(missing_ok=True)

        await asyncio.to_thread(_write_report)
        return str(target)

    @staticmethod
    def _list_child_dirs(target: Path) -> list[DirectoryEntry]:
        entries: list[DirectoryEntry] = []
        try:
            children = sorted(target.iterdir(), key=lambda p: p.name.lower())
        except PermissionError:
            return []
        for child in children:
            if child.name.startswith(".") or child.name in _IGNORED_NAMES:
                continue
            try:
                if not child.is_dir():
                    continue
                resolved = child.resolve()
                is_git = (resolved / ".git").exists()
            except OSError:
                continue
            entries.append(
                DirectoryEntry(
                    name=child.name,
                    path=str(resolved),
                    is_git_repo=is_git,
                )
            )
        return entries

    async def list_tree(
        self,
        workspace_path: str,
        *,
        rel_path: str = "",
        max_depth: int = 3,
    ) -> list[TreeNode]:
        root = self._resolve_root(workspace_path)
        target = self._resolve_inside(root, rel_path) if rel_path else root
        if not target.is_dir():
            return []
        return await asyncio.to_thread(self._scan_dir, root, target, max_depth, 0)

    async def read_file(self, workspace_path: str, rel_path: str) -> FilePreview:
        root = self._resolve_root(workspace_path)
        target = self._resolve_inside(root, rel_path)

        def _read_bounded() -> tuple[bytes, int] | None:
            if not target.is_file():
                return None
            size = target.stat().st_size
            with target.open("rb") as fh:
                sample = fh.read(_MAX_FILE_PREVIEW_BYTES)
            return sample, size

        loaded = await asyncio.to_thread(_read_bounded)
        if loaded is None:
            raise InvalidWorkspaceError(rel_path, reason="File not found")
        sample, size = loaded
        truncated = size > _MAX_FILE_PREVIEW_BYTES
        if b"\x00" in sample:
            return FilePreview(
                path=target.relative_to(root).as_posix(),
                content="",
                is_binary=True,
                truncated=truncated,
                size=size,
            )
        return FilePreview(
            path=target.relative_to(root).as_posix(),
            content=sample.decode("utf-8", errors="replace"),
            is_binary=False,
            truncated=truncated,
            size=size,
        )

    async def get_diff(self, workspace_path: str) -> WorkspaceDiffResponse:
        root = self._resolve_root(workspace_path)
        is_git = (root / ".git").exists() or bool(
            await run_git(root, "rev-parse", "--is-inside-work-tree")
        )
        if not is_git:
            return WorkspaceDiffResponse(workspace_path=str(root))

        branch = await run_git(root, "rev-parse", "--abbrev-ref", "HEAD")
        git_head = await run_git(root, "rev-parse", "HEAD")
        raw_diff = await run_git(root, "diff", "--no-color", "HEAD")
        if not raw_diff:
            raw_diff = await run_git(root, "diff", "--no-color")

        parsed_files = parse_unified_diff(raw_diff)
        files: list[FileDiff] = [
            FileDiff(
                path=pf.path,
                status=pf.status,
                hunks=[
                    DiffHunk(
                        path=h.path,
                        name=h.name,
                        old_start=h.old_start,
                        old_count=h.old_count,
                        new_start=h.new_start,
                        new_count=h.new_count,
                        header=h.header,
                        lines=list(h.lines),
                    )
                    for h in pf.hunks
                ],
            )
            for pf in parsed_files
        ]

        seen_paths = {f.path for f in files}
        status_raw = await run_git(root, "status", "--porcelain", "-z", "-uall")

        def _collect_untracked() -> list[FileDiff]:
            extra: list[FileDiff] = []
            for entry in status_raw.split("\x00"):
                if not entry.startswith("?? "):
                    continue
                untracked_rel = entry[3:]
                if not untracked_rel or untracked_rel in seen_paths:
                    continue
                lexical = root / untracked_rel
                if lexical.is_symlink():
                    continue
                try:
                    target = lexical.resolve()
                    target.relative_to(root)
                    if not target.is_file():
                        continue
                    with target.open("rb") as fh:
                        raw = fh.read(16_384)
                except (OSError, ValueError):
                    continue
                preview = raw.decode("utf-8", errors="replace") if b"\x00" not in raw else ""
                extra.append(
                    FileDiff(
                        path=untracked_rel,
                        status="untracked",
                        hunks=[],
                        preview_content=preview,
                    )
                )
            return extra

        files.extend(await asyncio.to_thread(_collect_untracked))

        return WorkspaceDiffResponse(
            workspace_path=str(root),
            branch=branch,
            git_head=git_head,
            files=files,
        )

    async def revert_diff(
        self,
        workspace_path: str,
        *,
        files: list[str] | None = None,
    ) -> WorkspaceDiffResponse:
        """Revert specific dirty/untracked files or the entire git working tree back to HEAD."""
        root = self._resolve_root(workspace_path)
        is_git = (root / ".git").exists() or (
            await run_git(root, "rev-parse", "--is-inside-work-tree") == "true"
        )
        if not is_git:
            raise DomainError(
                "Workspace is not a Git repository; use session turn revert instead.",
                status_code=400,
                code="GIT_REPO_REQUIRED",
            )

        def _lexical_confined(rel_item: str) -> tuple[Path, str]:
            clean = rel_item.strip().replace("\\", "/").lstrip("/")
            if not clean or ".." in Path(clean).parts:
                raise PathEscapeError(rel_item)
            lexical = root / clean
            parent_resolved = lexical.parent.resolve()
            try:
                parent_resolved.relative_to(root)
            except ValueError as exc:
                raise PathEscapeError(rel_item) from exc
            norm_rel = (parent_resolved / lexical.name).relative_to(root).as_posix()
            return parent_resolved / lexical.name, norm_rel

        if files is not None:
            for rel in files:
                lexical_target, norm_rel = _lexical_confined(rel)
                tracked_probe = await run_git(root, "ls-files", "--error-unmatch", "--", norm_rel)
                if tracked_probe:
                    await run_git(root, "checkout", "HEAD", "--", norm_rel)
                elif lexical_target.is_symlink() or lexical_target.is_file():
                    await asyncio.to_thread(lexical_target.unlink, True)
        else:
            status_raw = await run_git(root, "status", "--porcelain", "-z", "-uall")
            untracked: list[Path] = []
            has_tracked = False
            entries = status_raw.split("\x00")
            idx = 0
            while idx < len(entries):
                entry = entries[idx]
                idx += 1
                if len(entry) < 4:
                    continue
                status_code = entry[:2]
                rel_item = entry[3:]
                if status_code.startswith(("R", "C")) and idx < len(entries):
                    idx += 1
                if status_code == "??":
                    try:
                        lexical_target, _ = _lexical_confined(rel_item)
                        untracked.append(lexical_target)
                    except PathEscapeError:
                        continue
                else:
                    has_tracked = True
            if has_tracked:
                await run_git(root, "checkout", "HEAD", "--", ".")
            for lexical_target in untracked:
                if lexical_target.is_symlink() or lexical_target.is_file():
                    await asyncio.to_thread(lexical_target.unlink, True)

        return await self.get_diff(str(root))

    async def inspect_prompt_preview(
        self,
        workspace_path: str,
        mode: str = "ask",
    ) -> PromptPreviewResponse:
        """Return effective mode/base/memory/subagent system prompts for Trail inspection."""
        root = self._resolve_root(workspace_path)
        raw_mode = (mode or "ask").strip().lower()
        normalized_mode = raw_mode if raw_mode in MODE_PROMPTS else "ask"
        guard = ShellGuard()

        def _read_agents_md() -> str:
            try:
                target = self._resolve_inside(root, "AGENTS.md")
            except PathEscapeError:
                return ""
            if not target.exists() or not target.is_file():
                return ""
            data = target.read_bytes()[:_MAX_FILE_PREVIEW_BYTES]
            if b"\x00" in data[:4096]:
                return ""
            return guard.scrub_output(data.decode("utf-8", errors="replace"))

        repo_agents_md = await asyncio.to_thread(_read_agents_md)
        active_subagents = (
            {"explorer": SUBAGENT_PROMPTS["explorer"]}
            if normalized_mode == "ask"
            else dict(SUBAGENT_PROMPTS)
        )
        return PromptPreviewResponse(
            workspace_path=str(root),
            mode=normalized_mode,
            base_guidance=BASE_AGENT_GUIDANCE,
            mode_prompt=MODE_PROMPTS[normalized_mode],
            assembled_system_prompt=build_assembled_system_prompt(normalized_mode, str(root)),
            repo_agents_md=repo_agents_md,
            memory_template=PROJECT_MEMORY_SYSTEM_PROMPT,
            subagent_prompts=active_subagents,
        )

    @staticmethod
    def _resolve_root(workspace_path: str) -> Path:
        candidate = Path(workspace_path).expanduser().resolve()
        if not candidate.exists() or not candidate.is_dir():
            raise InvalidWorkspaceError(workspace_path)
        return candidate

    @staticmethod
    def _resolve_inside(root: Path, rel_path: str) -> Path:
        clean = rel_path.strip().lstrip("/")
        target = (root / clean).resolve()
        try:
            target.relative_to(root)
        except ValueError as exc:
            raise PathEscapeError(rel_path) from exc
        return target

    def _scan_dir(
        self,
        root: Path,
        current: Path,
        max_depth: int,
        depth: int,
    ) -> list[TreeNode]:
        if depth >= max_depth:
            return []
        entries = sorted(
            current.iterdir(),
            key=lambda p: (not p.is_dir(), p.name.lower()),
        )
        nodes: list[TreeNode] = []
        for entry in entries:
            if entry.name in _IGNORED_NAMES:
                continue
            if entry.is_symlink():
                try:
                    entry.resolve().relative_to(root)
                except ValueError:
                    continue
            rel = entry.relative_to(root).as_posix()
            is_dir = entry.is_dir()
            children = self._scan_dir(root, entry, max_depth, depth + 1) if is_dir else []
            size = 0 if is_dir else entry.stat().st_size
            nodes.append(
                TreeNode(
                    name=entry.name,
                    path=rel,
                    is_dir=is_dir,
                    size=size,
                    children=children,
                )
            )
        return nodes
