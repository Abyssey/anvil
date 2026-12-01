from __future__ import annotations

import asyncio
from collections.abc import Iterator
from contextlib import suppress
from pathlib import Path

from pydantic import BaseModel, Field

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.middleware import run_prompt as rp
from backend.app.domains.agent.middleware.git_evidence import run_git
from backend.app.domains.agent.shell_guard import ShellGuard
from backend.app.domains.agent.subagents import SUBAGENT_PROMPTS
from backend.app.domains.artifacts.entities import DiffHunk, FileDiff
from backend.app.domains.artifacts.walkthrough_diff import parse_unified_diff
from backend.app.shared.errors import DomainError, InvalidWorkspaceError, PathEscapeError

_MAX_PREVIEW_BYTES = 200_000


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


def _derr(msg: str, status: int, code: str) -> DomainError:
    return DomainError(msg, status_code=status, code=code)

def _read_sample(target: Path, limit: int) -> tuple[str, bool, int] | None:
    with suppress(OSError):
        if target.is_file():
            with target.open("rb") as fh:
                raw, size = fh.read(limit), target.stat().st_size
            return ("" if (b := b"\x00" in raw) else raw.decode("utf-8", errors="replace")), b, size
    return None

def _iter_porcelain_z(raw: str) -> Iterator[tuple[str, str]]:
    entries, idx = raw.split("\x00"), 0
    while idx < len(entries):
        entry, idx = entries[idx], idx + 1
        if len(entry) >= 4:
            code, rel = entry[:2], entry[3:]
            idx += int(code.startswith(("R", "C")) and idx < len(entries))
            yield code, rel

def _untracked_diffs(root: Path, seen: set[str], status_raw: str) -> list[FileDiff]:
    extra: list[FileDiff] = []
    for code, rel in _iter_porcelain_z(status_raw):
        if code == "??" and rel and rel not in seen and not (root / rel).is_symlink():
            with suppress(PathEscapeError):
                target = rc.resolve_confined(root, rel, reject_root=True)
                if (smp := _read_sample(target, 16_384)) is not None:
                    extra.append(
                        FileDiff(path=rel, status="untracked", hunks=[], preview_content=smp[0])
                    )
    return extra

def _read_agents_md(root: Path) -> str:
    with suppress(PathEscapeError):
        target = rc.resolve_confined(root, "AGENTS.md", reject_root=True)
        if (smp := _read_sample(target, _MAX_PREVIEW_BYTES)) is not None and not smp[1]:
            return ShellGuard().scrub_output(smp[0])
    return ""


class WorkspaceInspector:
    @staticmethod
    def _resolve_root(workspace_path: str) -> Path:
        if not (cand := Path(workspace_path).expanduser().resolve()).is_dir():
            raise InvalidWorkspaceError(workspace_path)
        return cand
    @staticmethod
    async def _is_git_repo(root: Path) -> bool:
        return (root / ".git").exists() or bool(
            await run_git(root, "rev-parse", "--is-inside-work-tree")
        )

    async def validate_workspace(self, workspace_path: str) -> WorkspaceInfo:
        root = self._resolve_root(workspace_path)
        is_git = await self._is_git_repo(root)
        branch = await run_git(root, "rev-parse", "--abbrev-ref", "HEAD") if is_git else ""
        return WorkspaceInfo(
            path=str(root), name=root.name or str(root), is_git_repo=is_git, branch=branch
        )

    async def browse_directories(
        self, workspace_path: str | None = None
    ) -> DirectoryBrowseResponse:
        target = self._resolve_root(workspace_path) if workspace_path else Path.home().resolve()
        info = await self.validate_workspace(str(target))
        dirs = await asyncio.to_thread(self._list_child_dirs, target)
        parent = str(target.parent) if target.parent != target else None
        return DirectoryBrowseResponse(
            current_path=str(target), parent_path=parent,
            is_git_repo=info.is_git_repo, branch=info.branch, directories=dirs,
        )

    async def create_directory(self, parent_path: str, name: str) -> WorkspaceInfo:
        parent, clean = self._resolve_root(parent_path), name.strip()
        if not clean or clean in {".", ".."} or any(c in clean for c in "/\\\x00"):
            raise _derr("Invalid folder name.", 400, "INVALID_DIRECTORY_NAME")
        target = rc.resolve_confined(parent, clean, reject_root=True)
        if target.exists() and not target.is_dir():
            raise _derr(f"A non-directory file already exists at '{target}'.", 409, "PATH_CONFLICT")
        try:
            await asyncio.to_thread(target.mkdir, parents=False, exist_ok=True)
        except OSError as exc:
            raise _derr(f"Create failed: {exc}", 400, "DIRECTORY_CREATE_FAILED") from exc
        return await self.validate_workspace(str(target))

    async def save_trace_report(self, workspace_path: str, rel_path: str, content: str) -> str:
        root = self._resolve_root(workspace_path)
        clean_rel = rel_path.strip().replace("\\", "/").lstrip("/")
        if ".." in Path(clean_rel).parts:
            raise PathEscapeError(rel_path)
        if not clean_rel:
            raise _derr("Report path must be a relative '.md' file.", 400, "INVALID_REPORT_PATH")
        cand = root / clean_rel
        if any(p.is_symlink() for p in (cand, *cand.parents) if root in p.parents):
            raise PathEscapeError(rel_path)
        target = rc.resolve_confined(root, clean_rel, reject_root=True)
        norm = target.relative_to(root).as_posix()
        if target.is_dir() or not norm.lower().endswith(".md"):
            raise _derr("Report path must point to a Markdown file.", 400, "INVALID_REPORT_PATH")
        if norm == ".git" or norm.startswith(".git/") or ShellGuard.is_verifier_rule_path(norm):
            raise _derr(f"Protected governance path '{norm}'.", 403, "GOVERNANCE_PATH_PROTECTED")
        raw = ShellGuard().scrub_output(content).encode("utf-8")
        await asyncio.to_thread(rc.atomic_write, target, raw)
        return str(target)

    @staticmethod
    def _list_child_dirs(target: Path) -> list[DirectoryEntry]:
        out: list[DirectoryEntry] = []
        with suppress(PermissionError):
            for child in sorted(target.iterdir(), key=lambda p: p.name.lower()):
                if not child.name.startswith(".") and child.name not in rc.WS_IGNORED:
                    with suppress(OSError):
                        if child.is_dir():
                            res = child.resolve()
                            out.append(DirectoryEntry(
                                name=child.name, path=str(res), is_git_repo=(res / ".git").exists()
                            ))
        return out

    async def list_tree(
        self, workspace_path: str, *, rel_path: str = "", max_depth: int = 3
    ) -> list[TreeNode]:
        root = self._resolve_root(workspace_path)
        target = rc.resolve_confined(root, rel_path) if rel_path else root
        if not target.is_dir():
            return []
        return await asyncio.to_thread(self._scan_dir, root, target, max_depth, 0)

    async def read_file(self, workspace_path: str, rel_path: str) -> FilePreview:
        root = self._resolve_root(workspace_path)
        target = rc.resolve_confined(root, rel_path)
        if (loaded := await asyncio.to_thread(_read_sample, target, _MAX_PREVIEW_BYTES)) is None:
            raise InvalidWorkspaceError(rel_path, reason="File not found")
        text, binary, size = loaded
        return FilePreview(
            path=target.relative_to(root).as_posix(), content=text,
            is_binary=binary, truncated=size > _MAX_PREVIEW_BYTES, size=size,
        )

    async def get_diff(self, workspace_path: str) -> WorkspaceDiffResponse:
        root = self._resolve_root(workspace_path)
        if not await self._is_git_repo(root):
            return WorkspaceDiffResponse(workspace_path=str(root))
        branch = await run_git(root, "rev-parse", "--abbrev-ref", "HEAD")
        git_head = await run_git(root, "rev-parse", "HEAD")
        raw = await run_git(root, "diff", "--no-color", "HEAD") or await run_git(
            root, "diff", "--no-color"
        )
        files = [
            FileDiff(path=p.path, status=p.status, hunks=[DiffHunk(**h.__dict__) for h in p.hunks])
            for p in parse_unified_diff(raw)
        ]
        st = await run_git(root, "status", "--porcelain", "-z", "-uall")
        files.extend(await asyncio.to_thread(_untracked_diffs, root, {f.path for f in files}, st))
        return WorkspaceDiffResponse(
            workspace_path=str(root), branch=branch, git_head=git_head, files=files
        )

    async def revert_diff(
        self, workspace_path: str, *, files: list[str] | None = None
    ) -> WorkspaceDiffResponse:
        root = self._resolve_root(workspace_path)
        if not await self._is_git_repo(root):
            raise _derr("Workspace is not a Git repository.", 400, "GIT_REPO_REQUIRED")
        untracked: list[Path] = []
        if files is not None:
            for rel in files:
                target, norm = rc.resolve_lexical_confined(root, rel)
                if await run_git(root, "ls-files", "--error-unmatch", "--", norm):
                    await run_git(root, "checkout", "HEAD", "--", norm)
                else:
                    untracked.append(target)
        else:
            has_tracked = False
            status_raw = await run_git(root, "status", "--porcelain", "-z", "-uall")
            for code, rel in _iter_porcelain_z(status_raw):
                if code == "??":
                    with suppress(PathEscapeError):
                        untracked.append(rc.resolve_lexical_confined(root, rel)[0])
                else:
                    has_tracked = True
            if has_tracked:
                await run_git(root, "checkout", "HEAD", "--", ".")
        for target in untracked:
            if target.is_symlink() or target.is_file():
                await asyncio.to_thread(target.unlink, True)
        return await self.get_diff(str(root))

    async def inspect_prompt_preview(
        self, workspace_path: str, mode: str = "ask"
    ) -> PromptPreviewResponse:
        root = self._resolve_root(workspace_path)
        norm_mode = m if (m := (mode or "ask").strip().lower()) in rp.MODE_PROMPTS else "ask"
        subs = (
            {"explorer": SUBAGENT_PROMPTS["explorer"]}
            if norm_mode == "ask" else dict(SUBAGENT_PROMPTS)
        )
        return PromptPreviewResponse(
            workspace_path=str(root), mode=norm_mode, base_guidance=rp.BASE_AGENT_GUIDANCE,
            mode_prompt=rp.MODE_PROMPTS[norm_mode],
            assembled_system_prompt=rp.build_assembled_system_prompt(norm_mode, str(root)),
            repo_agents_md=await asyncio.to_thread(_read_agents_md, root),
            memory_template=rp.PROJECT_MEMORY_SYSTEM_PROMPT, subagent_prompts=subs,
        )

    def _scan_dir(self, root: Path, current: Path, max_depth: int, depth: int) -> list[TreeNode]:
        if depth >= max_depth:
            return []
        nodes: list[TreeNode] = []
        for entry in sorted(current.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
            if entry.name in rc.WS_IGNORED or (
                entry.is_symlink() and not entry.resolve().is_relative_to(root)
            ):
                continue
            is_dir = entry.is_dir()
            children = self._scan_dir(root, entry, max_depth, depth + 1) if is_dir else []
            nodes.append(TreeNode(
                name=entry.name, path=entry.relative_to(root).as_posix(),
                is_dir=is_dir, size=0 if is_dir else entry.stat().st_size, children=children,
            ))
        return nodes
