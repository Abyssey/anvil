"""Local filesystem and Git repository inspector (zero agent/framework deps)."""

from __future__ import annotations

import asyncio
import os
import shutil
from collections.abc import Callable, Iterator
from contextlib import suppress
from pathlib import Path
from typing import Literal

from backend.app.domains.workspace.entities import (
    DiffHunk,
    DirectoryBrowseResponse,
    DirectoryEntry,
    FileDiff,
    FilePreview,
    MentionEntry,
    TreeNode,
    WorkspaceDiffResponse,
    WorkspaceInfo,
    WorkspaceSearchMatch,
    WorkspaceSearchResponse,
)
from backend.app.domains.workspace.mention_ranker import rank_mention_indices
from backend.app.shared import fs
from backend.app.shared.diff_parser import parse_unified_diff
from backend.app.shared.errors import DomainError, InvalidWorkspaceError, PathEscapeError
from backend.app.shared.git_cli import run_git, run_git_checked

_MAX_PREVIEW_BYTES = 200_000
_MAX_EDIT_BYTES = 1_000_000
_MAX_SEARCH_FILE_BYTES = 512_000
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

    def __init__(self, *, assert_workspace_writable: Callable[[str], None] | None = None) -> None:
        self._assert_writable = assert_workspace_writable

    @staticmethod
    def _resolve_root(workspace_path: str) -> Path:
        if not (cand := Path(workspace_path).expanduser().resolve()).is_dir():
            raise InvalidWorkspaceError(workspace_path)
        return cand

    def _resolve_mutable(self, workspace_path: str, rel_path: str) -> tuple[Path, Path, str]:
        root = self._resolve_root(workspace_path)
        if self._assert_writable is not None:
            self._assert_writable(str(root))
        target, norm = fs.resolve_lexical_confined(root, rel_path)
        cur = target.parent
        while cur != root and root in cur.parents:
            if cur.is_symlink():
                raise PathEscapeError(rel_path)
            cur = cur.parent
        low = norm.lower().strip("/")
        if low == ".git" or low.startswith(".git/"):
            raise _derr("Modifying .git internals is not allowed.", 403, "PROTECTED_WORKSPACE_PATH")
        return root, target, norm

    @staticmethod
    def _ensure_no_file_ancestor(root: Path, target: Path) -> None:
        cur = target.parent
        while cur != root and root in cur.parents:
            if (cur.exists() or cur.is_symlink()) and not cur.is_dir():
                raise _derr(
                    f"Parent path '{cur.relative_to(root).as_posix()}' is an existing file.",
                    409,
                    "PATH_CONFLICT",
                )
            cur = cur.parent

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

    async def write_file(
        self, workspace_path: str, rel_path: str, content: str, *, create_only: bool = False
    ) -> FilePreview:
        encoded = content.encode("utf-8")
        if len(encoded) > _MAX_EDIT_BYTES:
            raise _derr(f"File content exceeds {_MAX_EDIT_BYTES} bytes.", 413, "FILE_TOO_LARGE")
        if "\x00" in content:
            raise _derr(
                "Binary NUL bytes are not supported in text editor.",
                400,
                "INVALID_FILE_CONTENT",
            )
        root, target, norm = self._resolve_mutable(workspace_path, rel_path)
        if target.is_symlink():
            raise PathEscapeError(rel_path)
        self._ensure_no_file_ancestor(root, target)
        if target.is_dir():
            raise _derr(f"Cannot overwrite existing directory '{norm}'.", 409, "PATH_CONFLICT")
        if create_only and target.exists():
            raise _derr(f"File '{norm}' already exists.", 409, "PATH_CONFLICT")
        await asyncio.to_thread(fs.atomic_write, target, encoded)
        return FilePreview(
            path=norm, content=content, is_binary=False, truncated=False, size=len(encoded)
        )

    async def create_folder(self, workspace_path: str, rel_path: str) -> TreeNode:
        root, target, norm = self._resolve_mutable(workspace_path, rel_path)
        if target.is_symlink():
            raise PathEscapeError(rel_path)
        self._ensure_no_file_ancestor(root, target)
        if target.exists() and not target.is_dir():
            raise _derr(f"A file already exists at '{norm}'.", 409, "PATH_CONFLICT")
        try:
            await asyncio.to_thread(target.mkdir, parents=True, exist_ok=True)
        except OSError as exc:
            raise _derr(f"Failed to create folder: {exc}", 400, "DIRECTORY_CREATE_FAILED") from exc
        return TreeNode(name=target.name, path=norm, is_dir=True, size=0, children=[])

    async def move_entry(
        self, workspace_path: str, src_path: str, dst_path: str
    ) -> tuple[str, str]:
        root, src, src_norm = self._resolve_mutable(workspace_path, src_path)
        _, dst, dst_norm = self._resolve_mutable(workspace_path, dst_path)
        if not (src.exists() or src.is_symlink()):
            raise _derr(f"Source path not found: {src_norm}", 404, "FILE_NOT_FOUND")
        if src_norm == dst_norm:
            return src_norm, dst_norm
        if dst_norm.startswith(f"{src_norm}/"):
            raise _derr("Cannot move a folder into itself.", 400, "INVALID_MOVE_TARGET")
        if dst.exists() or dst.is_symlink():
            raise _derr(f"Destination already exists: {dst_norm}", 409, "PATH_CONFLICT")
        self._ensure_no_file_ancestor(root, dst)

        def _move() -> None:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(src), str(dst))

        await asyncio.to_thread(_move)
        return src_norm, dst_norm

    async def delete_entry(self, workspace_path: str, rel_path: str) -> None:
        _, target, norm = self._resolve_mutable(workspace_path, rel_path)
        if not (target.exists() or target.is_symlink()):
            raise _derr(f"Path not found: {norm}", 404, "FILE_NOT_FOUND")

        def _remove() -> None:
            if target.is_symlink() or target.is_file():
                target.unlink()
            elif target.is_dir():
                shutil.rmtree(target)

        await asyncio.to_thread(_remove)

    async def get_diff(self, workspace_path: str) -> WorkspaceDiffResponse:
        root = self._resolve_root(workspace_path)
        if not await self._is_git_repo(root):
            return WorkspaceDiffResponse(workspace_path=str(root))
        branch, git_head, st = await asyncio.gather(
            run_git(root, "rev-parse", "--abbrev-ref", "HEAD"),
            run_git(root, "rev-parse", "HEAD"),
            run_git(root, "status", "--porcelain", "-z", "-uall", strip_output=False),
        )
        if git_head:
            raw = await run_git(
                root, "diff", "--no-color", "HEAD", strip_output=False
            ) or await run_git(root, "diff", "--no-color", strip_output=False)
            parsed = parse_unified_diff(raw)
        else:
            cached, working = await asyncio.gather(
                run_git(root, "diff", "--no-color", "--cached", strip_output=False),
                run_git(root, "diff", "--no-color", strip_output=False),
            )
            by_path = {p.path: p for p in parse_unified_diff(cached)}
            for p in parse_unified_diff(working):
                by_path[p.path] = p
            parsed = list(by_path.values())
        files = [
            FileDiff(path=p.path, status=p.status, hunks=[DiffHunk(**h.__dict__) for h in p.hunks])
            for p in parsed
        ]
        files.extend(await asyncio.to_thread(_untracked_diffs, root, {f.path for f in files}, st))
        return WorkspaceDiffResponse(
            workspace_path=str(root), branch=branch, git_head=git_head, files=files
        )

    async def revert_diff(
        self, workspace_path: str, *, files: list[str] | None = None
    ) -> WorkspaceDiffResponse:
        root = self._resolve_root(workspace_path)
        if self._assert_writable is not None:
            self._assert_writable(str(root))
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

    async def search_workspace(
        self, workspace_path: str, query: str, *, limit: int = 40
    ) -> WorkspaceSearchResponse:
        """Search workspace filenames and file contents via native git grep + safe fallback."""
        root = self._resolve_root(workspace_path)
        needle = query.strip()
        if len(needle) < 2 or len(needle) > 200:
            return WorkspaceSearchResponse(workspace_path=str(root), query=needle)
        cap = max(1, min(limit, 100))
        file_cap = min(15, cap)
        matches: list[WorkspaceSearchMatch] = []
        truncated = False
        q_low = needle.lower()

        if await self._is_git_repo(root):
            (rc_ls, ls_out, _), (rc_g, grep_out, _) = await asyncio.gather(
                run_git_checked(
                    root,
                    "ls-files",
                    "--cached",
                    "--others",
                    "--exclude-standard",
                    strip_output=False,
                    max_stdout_bytes=4 * 1024 * 1024,
                ),
                run_git_checked(
                    root,
                    "grep",
                    "-n",
                    "-I",
                    "--untracked",
                    "--no-color",
                    "-i",
                    "-F",
                    "-m",
                    "5",
                    "--",
                    needle,
                    strip_output=False,
                    max_stdout_bytes=2 * 1024 * 1024,
                ),
            )
            if rc_ls == 0:
                for rel in ls_out.splitlines():
                    clean = rel.strip()
                    if not clean or q_low not in clean.lower():
                        continue
                    if len(matches) >= file_cap:
                        truncated = True
                        break
                    matches.append(WorkspaceSearchMatch(path=clean, kind="file"))

            if rc_g == 0 and len(matches) < cap:
                for raw_line in grep_out.splitlines():
                    parts = raw_line.split(":", 2)
                    if len(parts) < 3 or not parts[1].isdigit():
                        continue
                    if len(matches) >= cap:
                        truncated = True
                        break
                    matches.append(
                        WorkspaceSearchMatch(
                            path=parts[0],
                            line=int(parts[1]),
                            text=parts[2].strip()[:180],
                            kind="content",
                        )
                    )
            return WorkspaceSearchResponse(
                workspace_path=str(root), query=needle, matches=matches, truncated=truncated
            )

        matches, truncated = await asyncio.to_thread(
            self._search_non_git, root, q_low, file_cap, cap
        )
        return WorkspaceSearchResponse(
            workspace_path=str(root), query=needle, matches=matches, truncated=truncated
        )

    @staticmethod
    def _search_non_git(
        root: Path, q_low: str, file_cap: int, cap: int
    ) -> tuple[list[WorkspaceSearchMatch], bool]:
        file_hits: list[WorkspaceSearchMatch] = []
        content_hits: list[WorkspaceSearchMatch] = []
        truncated = False
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(
                d
                for d in dirnames
                if d not in _WS_IGNORED and not (Path(dirpath) / d).is_symlink()
            )
            for fname in sorted(filenames):
                fpath = Path(dirpath) / fname
                if fpath.is_symlink():
                    continue
                rel = fpath.relative_to(root).as_posix()
                if q_low in rel.lower():
                    if len(file_hits) < file_cap:
                        file_hits.append(WorkspaceSearchMatch(path=rel, kind="file"))
                    else:
                        truncated = True
                if len(content_hits) >= cap:
                    truncated = True
                    continue
                with suppress(OSError):
                    if fpath.stat().st_size > _MAX_SEARCH_FILE_BYTES:
                        continue
                    raw = fpath.read_bytes()
                    if b"\x00" in raw[:4096]:
                        continue
                    per_file = 0
                    for idx, line in enumerate(
                        raw.decode("utf-8", errors="replace").splitlines(), start=1
                    ):
                        if q_low in line.lower():
                            if len(content_hits) >= cap:
                                truncated = True
                                break
                            content_hits.append(
                                WorkspaceSearchMatch(
                                    path=rel, line=idx, text=line.strip()[:180], kind="content"
                                )
                            )
                            per_file += 1
                            if per_file >= 5:
                                break
        combined = [*file_hits, *content_hits]
        if len(combined) > cap:
            return combined[:cap], True
        return combined, truncated

    def _scan_dir(self, root: Path, current: Path, max_depth: int, depth: int) -> list[TreeNode]:
        if depth >= max_depth:
            return []
        entries: list[tuple[bool, str, Path, int]] = []
        with suppress(OSError), os.scandir(current) as it:
            for de in it:
                name = de.name
                if name in _WS_IGNORED:
                    continue
                with suppress(OSError):
                    is_link = de.is_symlink()
                    p = Path(de.path)
                    if is_link and not p.resolve().is_relative_to(root):
                        continue
                    is_dir = de.is_dir(follow_symlinks=True)
                    size = 0 if is_dir else de.stat(follow_symlinks=True).st_size
                    entries.append((is_dir, name, p, size))
        entries.sort(key=lambda item: (not item[0], item[1].lower()))
        nodes: list[TreeNode] = []
        for is_dir, name, p, size in entries:
            children = self._scan_dir(root, p, max_depth, depth + 1) if is_dir else []
            nodes.append(TreeNode(
                name=name,
                path=p.relative_to(root).as_posix(),
                is_dir=is_dir,
                size=size,
                children=children,
            ))
        return nodes

    async def list_mention_paths(
        self, workspace_path: str, *, query: str = "", limit: int = 50
    ) -> list[MentionEntry]:
        """List ranked file and directory candidates inside *workspace_path* for @ mentions."""
        root = self._resolve_root(workspace_path)
        cap = max(1, min(limit, 200))

        candidates: list[tuple[str, Literal["file", "dir"]]] = []
        if await self._is_git_repo(root):
            rc, out, _ = await run_git_checked(
                root,
                "ls-files",
                "-co",
                "--exclude-standard",
                "-z",
                strip_output=False,
            )
            if rc == 0:
                candidates = _extract_git_mention_candidates(out)
        if not candidates:
            candidates = await asyncio.to_thread(_collect_walk_mention_candidates, root)

        paths = [rel for rel, _ in candidates]
        is_dir_flags = [kind == "dir" for _, kind in candidates]
        top_indices = rank_mention_indices(paths, is_dir_flags, query, cap)
        selected = [candidates[idx] for idx in top_indices]
        return await asyncio.to_thread(_stat_mention_entries, root, selected)


def _has_ignored_segment(rel: str) -> bool:
    return any(part in _WS_IGNORED for part in rel.split("/"))


def _extract_git_mention_candidates(raw_out: str) -> list[tuple[str, Literal["file", "dir"]]]:
    files: list[str] = []
    dirs: set[str] = set()
    for raw_entry in raw_out.split("\x00"):
        rel = raw_entry.strip().strip("/")
        if not rel or _has_ignored_segment(rel):
            continue
        files.append(rel)
        parts = rel.split("/")
        for idx in range(1, len(parts)):
            dirs.add("/".join(parts[:idx]))
        if len(files) >= 8_000:
            break
    entries: list[tuple[str, Literal["file", "dir"]]] = [(d, "dir") for d in dirs]
    entries.extend((f, "file") for f in files)
    return entries


def _collect_walk_mention_candidates(root: Path) -> list[tuple[str, Literal["file", "dir"]]]:
    entries: list[tuple[str, Literal["file", "dir"]]] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(
            d
            for d in dirnames
            if d not in _WS_IGNORED and not (Path(dirpath) / d).is_symlink()
        )
        cur = Path(dirpath)
        for d in dirnames:
            entries.append(((cur / d).relative_to(root).as_posix(), "dir"))
            if len(entries) >= 4_000:
                return entries
        for fname in sorted(filenames):
            fpath = cur / fname
            if fpath.is_symlink():
                continue
            entries.append((fpath.relative_to(root).as_posix(), "file"))
            if len(entries) >= 4_000:
                return entries
    return entries


def _stat_mention_entries(
    root: Path, selected: list[tuple[str, Literal["file", "dir"]]]
) -> list[MentionEntry]:
    result: list[MentionEntry] = []
    for rel, kind in selected:
        size_bytes: int | None = None
        if kind == "file":
            with suppress(OSError):
                size_bytes = (root / rel).stat().st_size
        result.append(MentionEntry(path=rel, kind=kind, size_bytes=size_bytes))
    return result
