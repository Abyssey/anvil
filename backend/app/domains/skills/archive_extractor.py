"""Streaming tar.gz skill archive extraction, source validation, and security caps."""

from __future__ import annotations

import asyncio
import contextlib
import io
import logging
import os
import queue
import re
import tarfile
import threading
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import BinaryIO, NoReturn
from urllib.parse import urlparse

import httpx

from backend.app.domains.skills import frontmatter as fm_mod
from backend.app.shared.errors import DomainError

logger = logging.getLogger(__name__)
_rmax = os.environ.get("SKILLS_MAX_ARCHIVE_BYTES", "").strip()
MAX_ARCHIVE_BYTES = int(_rmax) if _rmax.isdigit() and int(_rmax) > 0 else 512 * 1024**2
MAX_EXTRACTED_BYTES, MAX_SKILL_FILE_COUNT = 10 * 1024**2, 200
MAX_TOTAL_BUFFERED_BYTES, MAX_ARCHIVE_MEMBERS, _NON_PRIO_CAP = 32 * 1024**2, 10_000, 16 * 1024**2
_GITHUB_SOURCE_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
_HOSTS = frozenset({"github.com", "www.github.com", "skills.sh", "www.skills.sh"})
_SKIP_DIRS = frozenset({".git", "node_modules", "dist", "build", "__pycache__"})
_PRIO = (
    "skills",
    "skills/.curated",
    "skills/.experimental",
    "skills/.system",
    ".agents/skills",
    ".claude/skills",
)
_Cand = tuple[str, fm_mod.ParsedSkillFrontmatter, str]


def fail_skill_operation(
    msg: str,
    status: int,
    code: str,
    event: str = "",
    *,
    stop: threading.Event | None = None,
    cause: BaseException | None = None,
    **kw: object,
) -> NoReturn:
    if stop:
        stop.set()
    if event:
        logger.warning(event, extra={"event": event, **kw})
    raise DomainError(msg, status, code) from cause


@dataclass(frozen=True)
class ExtractedSkillPackage:
    source: str
    skill_id: str
    name: str
    description: str
    license: str | None
    compatibility: str | None
    skill_md: str
    files: dict[str, bytes]


def validate_github_source(source: str) -> str:
    c = source.strip()
    if not _GITHUB_SOURCE_RE.fullmatch(c) or (set(c.split("/", 1)) & {".", ".."}):
        raise DomainError("Skill source must match safe 'owner/repo'.", 400, "INVALID_SKILL_SOURCE")
    return c


def normalize_skill_source_input(
    source: str, skill_id: str | None = None
) -> tuple[str, str | None]:
    c = source.strip()
    exp = skill_id.strip() if isinstance(skill_id, str) and skill_id.strip() else None
    if c.startswith(("https://", "http://")):
        u = urlparse(c)
        host, s = (u.hostname or "").lower(), [x for x in u.path.split("/") if x]
        if host not in _HOSTS or len(s) < 2:
            return c, exp
        inf = s[-1] if "skills.sh" in host and len(s) >= 3 else None
        if not inf and len(s) >= 5 and s[2] in {"tree", "blob"}:
            inf = (s[-2] if len(s) >= 6 else None) if s[-1].upper() == "SKILL.MD" else s[-1]
        return f"{s[0]}/{s[1].removesuffix('.git')}", exp or inf
    if "@" in c:
        a, b = c.split("@", 1)
        return a.strip(), exp or b.strip() or None
    p = [x for x in c.split("/") if x]
    if (
        len(p) == 3
        and c[0] not in "./"
        and not (set(p) & {".", ".."})
        and not (set(c) & {"?", "#"})
        and _GITHUB_SOURCE_RE.fullmatch(f"{p[0]}/{p[1]}")
    ):
        return f"{p[0]}/{p[1]}", exp or p[2]
    return c, exp


def _slug(v: str) -> str:
    return re.sub(r"[\s_]+", "-", v.strip().lower())


def skill_dir_priority_rank(sdir: str) -> tuple[int, int, str]:
    if not sdir:
        return (len(_PRIO), 0, "")
    par = "" if (p := str(PurePosixPath(sdir).parent)) == "." else p
    if par in _PRIO:
        return (_PRIO.index(par), 0, sdir)
    return (len(_PRIO) + 1, len(PurePosixPath(sdir).parts), sdir)


class _StreamChunkReader(io.RawIOBase):
    def __init__(
        self, chunk_queue: queue.Queue[bytes | BaseException | None], stop_event: threading.Event
    ) -> None:
        super().__init__()
        self._q, self._stop, self._buf, self._eof = chunk_queue, stop_event, bytearray(), False

    def readable(self) -> bool:
        return True

    def readinto(self, b: bytearray | memoryview) -> int:  # type: ignore[override]
        mv = memoryview(b)
        while not self._buf and not self._eof and mv:
            try:
                it = (
                    None
                    if (self._stop.is_set() and self._q.empty())
                    else self._q.get(timeout=0.05)
                )
            except queue.Empty:
                self._eof = self._stop.is_set()
                continue
            if isinstance(it, BaseException):
                raise it
            self._eof = it is None
            if it:
                self._buf.extend(it)
        n = min(len(mv), len(self._buf))
        mv[:n], self._buf[:n] = self._buf[:n], b""
        return n

    def close(self) -> None:
        self._stop.set()
        with contextlib.suppress(queue.Empty):
            while True:
                self._q.get_nowait()
        super().close()


def _select_candidate(
    cands: list[_Cand], *, skill_id: str | None, repo: str, source: str
) -> _Cand:
    def _find(t: str, slug: bool = False) -> _Cand | None:
        fn = _slug if slug else str
        return next(
            (c for c in cands if fn(t) in {fn(PurePosixPath(c[0]).name), fn(c[1].name)}), None
        )

    if skill_id and (t := skill_id.strip()):
        if m := (_find(t) or _find(t, True)):
            return m
        raise DomainError(f"Skill '{t}' not found in '{source}'.", 404, "SKILL_NOT_FOUND")
    if m := (cands[0] if len(cands) == 1 else _find(repo, True)):
        return m
    raise DomainError(f"Multiple skills in '{source}'.", 400, "AMBIGUOUS_SKILL_SOURCE")


def extract_skill_from_tar_stream(
    fileobj: BinaryIO,
    *,
    source: str,
    skill_id: str | None = None,
    stop_event: threading.Event | None = None,
) -> ExtractedSkillPackage:
    src = validate_github_source(source)
    tgt = skill_id.strip() if isinstance(skill_id, str) and skill_id.strip() else None
    ntgt = _slug(tgt) if tgt else None
    buffered: dict[str, bytes | None] = {}
    unsafe, seen_dirs, cands = [], set(), []
    early_dir: str | None = None
    non_prio = total_buf = members = 0
    try:
        with tarfile.open(fileobj=fileobj, mode="r|gz") as tf:
            for m in tf:
                members += 1
                if members > MAX_ARCHIVE_MEMBERS:
                    fail_skill_operation(
                        "Too many archive members.", 413, "SKILL_TOO_LARGE", stop=stop_event
                    )
                raw = m.name
                parts = PurePosixPath(raw).parts if raw else ()
                if not raw or "\x00" in raw or "\\" in raw or raw.startswith("/") or ".." in parts:
                    raise DomainError("Unsafe archive path.", 400, "UNSAFE_SKILL_ARCHIVE")
                if not (clean := [p for p in parts if p not in ("", ".")]):
                    continue
                rel = "/".join(clean[1:] if len(clean) > 1 else clean)
                if early_dir and rel and rel != early_dir and not rel.startswith(f"{early_dir}/"):
                    if stop_event:
                        stop_event.set()
                    break
                if m.issym() or m.islnk() or m.isfifo() or m.isdev():
                    if rel:
                        unsafe.append(rel)
                    continue
                if not m.isfile() or not rel or (set(PurePosixPath(rel).parts) & _SKIP_DIRS):
                    continue
                p = PurePosixPath(rel)
                is_md, par = p.name == "SKILL.md", ("" if str(p.parent) == "." else str(p.parent))
                is_prio = True
                if is_md:
                    seen_dirs.add(par)
                else:
                    anc = p.parts[:-1]
                    is_prio = (
                        not anc
                        or anc[0] in {"skills", ".agents", ".claude"}
                        or (ntgt is not None and any(_slug(s) == ntgt for s in anc))
                    )
                    if not is_prio and non_prio >= _NON_PRIO_CAP:
                        continue
                cap = fm_mod.MAX_SKILL_FILE_SIZE if is_md else MAX_EXTRACTED_BYTES
                f = tf.extractfile(m) if 0 <= m.size <= cap else None
                data = f.read(cap + 1) if f else None
                if data is None or len(data) > cap:
                    if m.size < 0 or m.size > cap or data is not None:
                        buffered[rel] = None
                    continue
                buffered[rel] = data
                if is_md:
                    with contextlib.suppress(UnicodeDecodeError, ValueError):
                        txt = data.decode("utf-8")
                        fm = fm_mod.parse_skill_frontmatter(txt, strict_name=True)
                        cands.append((par, fm, txt))
                        if (
                            tgt
                            and par
                            and skill_dir_priority_rank(par)[0] == 0
                            and tgt in {PurePosixPath(par).name, fm.name}
                        ):
                            early_dir = par
                else:
                    total_buf += len(data)
                    if total_buf > MAX_TOTAL_BUFFERED_BYTES:
                        fail_skill_operation(
                            "Buffered cap exceeded.", 413, "SKILL_TOO_LARGE", stop=stop_event
                        )
                    if not is_prio:
                        non_prio += len(data)
    except DomainError:
        raise
    except (tarfile.TarError, OSError, EOFError) as exc:
        fail_skill_operation(
            "Corrupt archive.", 400, "INVALID_SKILL_ARCHIVE", "skills.archive_corrupt", cause=exc
        )
    if not seen_dirs:
        if unsafe:
            raise DomainError("Disallowed symlink or special file.", 400, "UNSAFE_SKILL_ARCHIVE")
        raise DomainError(f"No SKILL.md found in '{src}'.", 404, "SKILL_NOT_FOUND")
    cands.sort(key=lambda c: skill_dir_priority_rank(c[0]))
    if not cands:
        raise DomainError(f"No valid SKILL.md in '{src}'.", 400, "INVALID_SKILL_METADATA")
    sel_dir, fm, sel_md = _select_candidate(
        cands, skill_id=skill_id, repo=src.split("/", 1)[1], source=src
    )
    fm_mod.validate_skill_name(fm.name)
    pfx = f"{sel_dir}/" if sel_dir else ""
    if any((u == sel_dir or u.startswith(pfx)) if pfx else True for u in unsafe):
        fail_skill_operation(
            "Disallowed member.", 400, "UNSAFE_SKILL_ARCHIVE", "skills.archive_rejected"
        )
    files, total_bytes = {}, 0
    for rel, raw_b in sorted(buffered.items()):
        if pfx and not rel.startswith(pfx):
            continue
        if len(files) >= MAX_SKILL_FILE_COUNT:
            raise DomainError("Exceeds max file count.", 413, "SKILL_TOO_MANY_FILES")
        if raw_b is None or total_bytes + len(raw_b) > MAX_EXTRACTED_BYTES:
            raise DomainError("Exceeds max extracted size.", 413, "SKILL_TOO_LARGE")
        total_bytes += len(raw_b)
        files[rel[len(pfx) :]] = raw_b
    rid = tgt or (PurePosixPath(sel_dir).name if sel_dir else fm.name)
    return ExtractedSkillPackage(
        src, rid, fm.name, fm.description, fm.license, fm.compatibility, sel_md, files
    )


def extract_skill_from_tar_bytes(
    archive_bytes: bytes, *, source: str, skill_id: str | None = None
) -> ExtractedSkillPackage:
    return extract_skill_from_tar_stream(
        io.BytesIO(archive_bytes), source=source, skill_id=skill_id
    )


async def pump_archive_response(
    resp: httpx.Response, source: str, skill_id: str | None
) -> ExtractedSkillPackage:
    q: queue.Queue[bytes | BaseException | None] = queue.Queue(maxsize=16)
    stop = threading.Event()
    reader = _StreamChunkReader(q, stop)

    def _worker() -> ExtractedSkillPackage:
        with reader:
            return extract_skill_from_tar_stream(
                reader, source=source, skill_id=skill_id, stop_event=stop  # type: ignore[arg-type]
            )

    fut = asyncio.get_running_loop().run_in_executor(None, _worker)

    async def _put(item: bytes | BaseException | None) -> None:
        while not stop.is_set() and not fut.done():
            try:
                q.put_nowait(item)
                return
            except queue.Full:
                await asyncio.sleep(0.005)

    def _end(item: BaseException | None) -> None:
        if not fut.done():
            stop.set()
            if item is not None:
                with contextlib.suppress(queue.Empty):
                    q.get_nowait()
            with contextlib.suppress(queue.Full):
                q.put_nowait(item)

    total = 0
    try:
        async for chunk in resp.aiter_bytes(chunk_size=65536):
            if stop.is_set() or fut.done():
                break
            total += len(chunk)
            if total > MAX_ARCHIVE_BYTES:
                raise DomainError("Archive exceeds cap.", 413, "SKILL_ARCHIVE_TOO_LARGE")
            await _put(chunk)
        await _put(None)
    except BaseException as exc:
        _end(exc)
        await asyncio.gather(fut, return_exceptions=True)
        raise
    finally:
        _end(None)
    return await fut
