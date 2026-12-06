"""Read-only virtual mount (/skills/) aggregating bundled, global, and workspace skills."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import suppress
from pathlib import Path, PurePosixPath

from deepagents.backends import protocol as bp
from deepagents.backends.utils import create_file_data, slice_read_response

from backend.app.domains.agent.run_context import RunContext

_RO_ERR = "Skills directory (/skills/) is read-only."
_MAX_BYTES = 10 * 1024 * 1024


def _confined(cand: Path, bound: Path) -> Path | None:
    if not cand.is_symlink():
        with suppress(OSError):
            res = cand.resolve()
            return res if res.is_relative_to(bound) else None
    return None


def _is_regular(cand: Path, bound: Path) -> bool:
    if (res := _confined(cand, bound)) is not None and res.is_file():
        with suppress(OSError):
            return res.stat().st_size <= _MAX_BYTES
    return False


class ReadOnlySkillMount(bp.BackendProtocol):
    """Read-only virtual backend serving Agent Skills per active run."""

    def __init__(self, bundled_skills_dir: Path, *, global_skills_dir: Path | None = None) -> None:
        self._bundled = bundled_skills_dir.resolve()
        self._global = global_skills_dir.resolve() if global_skills_dir else None

    def _collect_skills(self) -> dict[str, Path]:
        cands: list[tuple[Path, Path]] = [(self._bundled, self._bundled)]
        if self._global is not None and self._global != self._bundled:
            cands.append((self._global, self._global))
        if (cat := RunContext.current_or_none()) is not None:
            ws = cat.workspace_path.resolve()
            for d in (ws / ".claude" / "skills", ws / ".agents" / "skills", *cat.extra_skills_dirs):
                cands.append((d, ws if not d.is_symlink() and d.is_relative_to(ws) else d))
        found, seen = {}, set()
        for cand, bound in cands:
            if (root := _confined(cand, bound)) and root.is_dir() and root not in seen:
                seen.add(root)
                eff = bound if bound != cand else root
                with suppress(OSError):
                    for entry in sorted(root.iterdir()):
                        res = _confined(entry, eff)
                        if res and res.is_dir() and _is_regular(res / "SKILL.md", res):
                            found[entry.name] = res
        if (cat := RunContext.current_or_none()) is not None and cat.disabled_skills:
            for disabled_name in cat.disabled_skills:
                found.pop(disabled_name, None)
        return found

    def _resolve_path(self, path: str) -> tuple[Path, Path] | None:
        parts = [p for p in PurePosixPath("/" + path.lstrip("/")).parts if p != "/"]
        if parts and parts[0] == "skills":
            parts = parts[1:]
        if not parts or ".." in parts or (sdir := self._collect_skills().get(parts[0])) is None:
            return None
        cur = sdir
        for seg in parts[1:]:
            if (cur := cur / seg).is_symlink():
                return None
        return (res, sdir) if (res := _confined(cur, sdir)) is not None else None

    def _iter_files(self) -> Iterator[tuple[str, str, Path]]:
        for name, sdir in sorted(self._collect_skills().items()):
            for cand in sorted(sdir.rglob("*")):
                if _is_regular(cand, sdir):
                    yield name, cand.relative_to(sdir).as_posix(), cand

    def ls(self, path: str) -> bp.LsResult:
        norm = "/" + path.strip("/")
        if norm in {"/", "/skills"}:
            entries = [{"path": f"/{n}", "is_dir": True} for n in sorted(self._collect_skills())]
            return bp.LsResult(entries=entries)
        if (pair := self._resolve_path(path)) is None or not pair[0].is_dir():
            return bp.LsResult(entries=[])
        resolved, sdir = pair
        prefix, entries = norm.rstrip("/"), []
        for item in sorted(resolved.iterdir()):
            if (res := _confined(item, sdir)) is not None:
                with suppress(OSError):
                    sz = res.stat().st_size if res.is_file() else 0
                    p_str = f"{prefix}/{item.name}"
                    entries.append({"path": p_str, "is_dir": res.is_dir(), "size": sz})
        return bp.LsResult(entries=entries)

    def read(self, file_path: str, offset: int = 0, limit: int = 2000) -> bp.ReadResult:
        if (pair := self._resolve_path(file_path)) is None or not _is_regular(*pair):
            return bp.ReadResult(error=f"File '{file_path}' not found")
        try:
            text = pair[0].read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            return bp.ReadResult(error=f"Failed to read '{file_path}': {exc}")
        return slice_read_response(create_file_data(text), offset, limit)

    def download_files(self, paths: list[str]) -> list[bp.FileDownloadResponse]:
        out: list[bp.FileDownloadResponse] = []
        for p in paths:
            if (pair := self._resolve_path(p)) is not None and _is_regular(*pair):
                with suppress(OSError):
                    out.append(bp.FileDownloadResponse(path=p, content=pair[0].read_bytes()))
                    continue
            out.append(bp.FileDownloadResponse(path=p, error="file_not_found"))
        return out

    def glob(self, pattern: str, path: str = "/") -> bp.GlobResult:
        pat = pattern.lstrip("/")
        return bp.GlobResult(matches=[
            {"path": f"/{s}/{r}", "is_dir": False, "size": c.stat().st_size}
            for s, r, c in self._iter_files()
            if PurePosixPath(f"{s}/{r}").match(pat) or pat in {"*", "**", "**/*"}
        ])

    def grep(
        self, pattern: str, path: str | None = None, glob: str | None = None,
        *, max_count: int | None = None,
    ) -> bp.GrepResult:
        gpat, matches = (glob.lstrip("/") if glob else "*.md"), []
        for s, rel, cand in self._iter_files():
            if PurePosixPath(rel).match(gpat):
                with suppress(OSError):
                    lines = cand.read_text(encoding="utf-8", errors="replace").splitlines()
                    for ln, line in enumerate(lines, start=1):
                        if pattern in line:
                            matches.append({"path": f"/{s}/{rel}", "line": ln, "text": line})
                            if max_count is not None and len(matches) >= max_count:
                                return bp.GrepResult(matches=matches)
        return bp.GrepResult(matches=matches)

    def write(self, file_path: str, content: str) -> bp.WriteResult:
        return bp.WriteResult(error=_RO_ERR)

    def edit(self, file_path: str, old: str, new: str, replace_all: bool = False) -> bp.EditResult:
        return bp.EditResult(error=_RO_ERR)

    def delete(self, file_path: str) -> bp.DeleteResult:
        return bp.DeleteResult(error=_RO_ERR)

    def upload_files(self, files: list[tuple[str, bytes]]) -> list[bp.FileUploadResponse]:
        return [bp.FileUploadResponse(path=p, error="permission_denied") for p, _ in files]
