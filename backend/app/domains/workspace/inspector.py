"""Local filesystem and Git repository inspector (zero agent/framework deps)."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from contextlib import suppress
from pathlib import Path

from backend.app.domains.workspace.entities import (
    DiffHunk,
    DirectoryBrowseResponse,
    DirectoryEntry,
    FileDiff,
    FilePreview,
    TreeNode,
    WorkspaceDiffResponse,
    WorkspaceInfo,
)
from backend.app.domains.workspace.git_cli import run_git
from backend.app.shared import fs
from backend.app.shared.diff_parser import parse_unified_diff
from backend.app.shared.errors import DomainError, InvalidWorkspaceError, PathEscapeError

_MAX_PREVIEW_BYTES = 200_000
_WS_IGNORED = frozenset({
    ".git", "node_modules", ".venv", "__pycache__", "dist", ".data", ".pytest_cache"
})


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
                target = fs.resolve_confined(root, rel, reject_root=True)
                if (smp := _read_sample(target, 16_384)) is not None:
                    extra.append(
                        FileDiff(path=rel, status="untracked", hunks=[], preview_content=smp[0])
                    )
    return extra


class WorkspaceInspector:
    """Inspect directories, files, and Git diffs confined strictly inside a workspace."""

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
        target = fs.resolve_confined(parent, clean, reject_root=True)
        if target.exists() and not target.is_dir():
            raise _derr(f"A non-directory file already exists at '{target}'.", 409, "PATH_CONFLICT")
        try:
            await asyncio.to_thread(target.mkdir, parents=False, exist_ok=True)
        except OSError as exc:
            raise _derr(f"Create failed: {exc}", 400, "DIRECTORY_CREATE_FAILED") from exc
        return await self.validate_workspace(str(target))

    @staticmethod
    def _list_child_dirs(target: Path) -> list[DirectoryEntry]:
        out: list[DirectoryEntry] = []
        with suppress(PermissionError):
            for child in sorted(target.iterdir(), key=lambda p: p.name.lower()):
                if not child.name.startswith(".") and child.name not in _WS_IGNORED:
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
        target = fs.resolve_confined(root, rel_path) if rel_path else root
        if not target.is_dir():
            return []
        return await asyncio.to_thread(self._scan_dir, root, target, max_depth, 0)

    async def read_file(self, workspace_path: str, rel_path: str) -> FilePreview:
        root = self._resolve_root(workspace_path)
        target = fs.resolve_confined(root, rel_path)
        if (loaded := await asyncio.to_thread(_read_sample, target, _MAX_PREVIEW_BYTES)) is None:
            raise InvalidWorkspaceError(rel_path, reason="File not found")
        text, binary, size = loaded
        return FilePreview(
            path=target.relative_to(root).as_posix(), content=text,
            is_binary=binary, truncated=size > _MAX_PREVIEW_BYTES, size=size,
        )

    async def resolve_download_file(self, workspace_path: str, rel_path: str) -> Path:
        root = self._resolve_root(workspace_path)
        target = fs.resolve_confined(root, rel_path, reject_root=True)
        if not await asyncio.to_thread(target.is_file):
            raise InvalidWorkspaceError(rel_path, reason="File not found")
        return target

    async def get_diff(self, workspace_path: str) -> WorkspaceDiffResponse:
        root = self._resolve_root(workspace_path)
        if not await self._is_git_repo(root):
            return WorkspaceDiffResponse(workspace_path=str(root))
        branch = await run_git(root, "rev-parse", "--abbrev-ref", "HEAD")
        git_head = await run_git(root, "rev-parse", "HEAD")
        if git_head:
            raw = await run_git(
                root, "diff", "--no-color", "HEAD", strip_output=False
            ) or await run_git(root, "diff", "--no-color", strip_output=False)
            parsed = parse_unified_diff(raw)
        else:
            cached = await run_git(root, "diff", "--no-color", "--cached", strip_output=False)
            working = await run_git(root, "diff", "--no-color", strip_output=False)
            by_path = {p.path: p for p in parse_unified_diff(cached)}
            for p in parse_unified_diff(working):
                by_path[p.path] = p
            parsed = list(by_path.values())
        files = [
            FileDiff(path=p.path, status=p.status, hunks=[DiffHunk(**h.__dict__) for h in p.hunks])
            for p in parsed
        ]
        st = await run_git(root, "status", "--porcelain", "-z", "-uall", strip_output=False)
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
                target, norm = fs.resolve_lexical_confined(root, rel)
                if await run_git(root, "ls-files", "--error-unmatch", "--", norm):
                    await run_git(root, "checkout", "HEAD", "--", norm)
                else:
                    untracked.append(target)
        else:
            has_tracked = False
            status_raw = await run_git(
                root, "status", "--porcelain", "-z", "-uall", strip_output=False
            )
            for code, rel in _iter_porcelain_z(status_raw):
                if code == "??":
                    with suppress(PathEscapeError):
                        untracked.append(fs.resolve_lexical_confined(root, rel)[0])
                else:
                    has_tracked = True
            if has_tracked:
                await run_git(root, "checkout", "HEAD", "--", ".")
        for target in untracked:
            if target.is_symlink() or target.is_file():
                await asyncio.to_thread(target.unlink, True)
        return await self.get_diff(str(root))

    def _scan_dir(self, root: Path, current: Path, max_depth: int, depth: int) -> list[TreeNode]:
        if depth >= max_depth:
            return []
        nodes: list[TreeNode] = []
        for entry in sorted(current.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
            if entry.name in _WS_IGNORED or (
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
