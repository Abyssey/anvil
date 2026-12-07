"""Streaming tar.gz skill archive extraction, GitHub URL parsing, and security caps."""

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
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import BinaryIO, NoReturn
from urllib.parse import unquote, urlparse

import httpx

from backend.app.domains.skills import frontmatter as fm_mod
from backend.app.shared.errors import DomainError

logger = logging.getLogger(__name__)
_rmax = os.environ.get("SKILLS_MAX_ARCHIVE_BYTES", "").strip()
MAX_ARCHIVE_BYTES = int(_rmax) if _rmax.isdigit() and int(_rmax) > 0 else 512 * 1024**2
MAX_EXTRACTED_BYTES, MAX_SKILL_FILE_COUNT = 10 * 1024**2, 200
MAX_TOTAL_BUFFERED_BYTES, MAX_ARCHIVE_MEMBERS, _NON_PRIO_CAP = 32 * 1024**2, 10_000, 16 * 1024**2
_GITHUB_SOURCE_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
_SAFE_REF_RE = re.compile(r"^[A-Za-z0-9._/-]+$")
_GITHUB_HOSTS = frozenset({"github.com", "www.github.com"})
_RAW_GITHUB_HOSTS = frozenset({"raw.githubusercontent.com"})
_SKILLS_SH_HOSTS = frozenset({"skills.sh", "www.skills.sh"})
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
    origin_url: str | None = None


@dataclass(frozen=True)
class DiscoveredSkillRecord:
    skill_id: str
    name: str
    description: str
    path: str
    license: str | None
    compatibility: str | None
    file_count: int
    content: str


@dataclass(frozen=True)
class ParsedSkillSource:
    source: str
    ref: str | None = None
    subpath: str | None = None
    skill_id: str | None = None
    raw_url: str | None = None
    is_github_url: bool = False


def validate_github_source(source: str) -> str:
    c = source.strip()
    if not _GITHUB_SOURCE_RE.fullmatch(c) or (set(c.split("/", 1)) & {".", ".."}):
        raise DomainError("Skill source must match safe 'owner/repo'.", 400, "INVALID_SKILL_SOURCE")
    return c


def _validate_ref(ref: str | None) -> str | None:
    if ref is None:
        return None
    r = ref.strip().strip("/")
    if not r:
        return None
    if not _SAFE_REF_RE.fullmatch(r) or ".." in r.split("/") or "//" in r:
        raise DomainError("Invalid Git ref in skill URL.", 400, "INVALID_SKILL_SOURCE")
    return r


def _validate_subpath(subpath: str | None) -> str | None:
    if subpath is None:
        return None
    clean = subpath.strip().strip("/")
    if not clean:
        return ""
    if "\x00" in clean or "\\" in clean:
        raise DomainError("Unsafe subpath in skill URL.", 400, "INVALID_SKILL_SOURCE")
    parts = [p for p in PurePosixPath(clean).parts if p not in ("", ".")]
    if any(p == ".." for p in parts):
        raise DomainError("Unsafe subpath in skill URL.", 400, "INVALID_SKILL_SOURCE")
    return "/".join(parts)


def parse_skill_source(source: str, skill_id: str | None = None) -> ParsedSkillSource:
    """Parse GitHub repo/tree/blob/raw URLs, skills.sh URLs, or owner/repo[@skill] shorthands."""
    c = source.strip()
    exp = skill_id.strip() if isinstance(skill_id, str) and skill_id.strip() else None
    if c.startswith(("https://", "http://")):
        u = urlparse(c)
        host = (u.hostname or "").lower()
        segs = [unquote(x) for x in u.path.split("/") if x]
        if host in _GITHUB_HOSTS and len(segs) >= 2:
            repo_src = f"{segs[0]}/{segs[1].removesuffix('.git')}"
            ref: str | None = None
            subpath: str | None = None
            inf_sid: str | None = None
            if len(segs) >= 4 and segs[2] in {"tree", "blob"}:
                ref = _validate_ref(segs[3])
                tail = segs[4:]
                if tail and tail[-1].upper() == "SKILL.MD":
                    tail = tail[:-1]
                    subpath = _validate_subpath("/".join(tail))
                    inf_sid = tail[-1] if tail else None
                elif tail:
                    subpath = _validate_subpath("/".join(tail))
                    inf_sid = tail[-1] if segs[2] == "blob" else None
            return ParsedSkillSource(
                source=repo_src,
                ref=ref,
                subpath=subpath,
                skill_id=exp or inf_sid,
                is_github_url=True,
            )
        if host in _RAW_GITHUB_HOSTS and len(segs) >= 4:
            if u.scheme != "https":
                raise DomainError(
                    "raw.githubusercontent.com URL must use https://.", 400, "INVALID_SKILL_SOURCE"
                )
            repo_src = f"{segs[0]}/{segs[1].removesuffix('.git')}"
            rest = segs[2:]
            if len(rest) >= 4 and rest[0] == "refs" and rest[1] in {"heads", "tags"}:
                ref = _validate_ref(rest[2])
                file_parts = rest[3:]
            else:
                ref = _validate_ref(rest[0])
                file_parts = rest[1:]
            if not file_parts or file_parts[-1].upper() != "SKILL.MD":
                raise DomainError(
                    "Raw GitHub URL must point directly to a SKILL.md file.",
                    400,
                    "INVALID_SKILL_SOURCE",
                )
            dir_parts = file_parts[:-1]
            subpath = _validate_subpath("/".join(dir_parts))
            safe_raw = f"https://raw.githubusercontent.com/{'/'.join(segs)}"
            return ParsedSkillSource(
                source=repo_src,
                ref=ref,
                subpath=subpath,
                skill_id=exp or (dir_parts[-1] if dir_parts else None),
                raw_url=safe_raw,
                is_github_url=True,
            )
        if host in _SKILLS_SH_HOSTS and len(segs) >= 2:
            repo_src = f"{segs[0]}/{segs[1].removesuffix('.git')}"
            inf_sid = segs[-1] if len(segs) >= 3 else None
            return ParsedSkillSource(source=repo_src, skill_id=exp or inf_sid)
        return ParsedSkillSource(source=c, skill_id=exp)
    if "@" in c:
        a, b = c.split("@", 1)
        return ParsedSkillSource(source=a.strip(), skill_id=exp or b.strip() or None)
    p = [x for x in c.split("/") if x]
    if (
        len(p) == 3
        and c[0] not in "./"
        and not (set(p) & {".", ".."})
        and not (set(c) & {"?", "#"})
        and _GITHUB_SOURCE_RE.fullmatch(f"{p[0]}/{p[1]}")
    ):
        return ParsedSkillSource(source=f"{p[0]}/{p[1]}", skill_id=exp or p[2])
    return ParsedSkillSource(source=c, skill_id=exp)


def normalize_skill_source_input(
    source: str, skill_id: str | None = None
) -> tuple[str, str | None]:
    parsed = parse_skill_source(source, skill_id)
    inferred = parsed.skill_id
    if not inferred and parsed.subpath:
        inferred = PurePosixPath(parsed.subpath).name
    return parsed.source, inferred


def build_github_origin_url(
    source: str, *, ref: str | None = None, path: str = "", raw_url: str | None = None
) -> str:
    if raw_url:
        return raw_url
    clean_path = path.strip("/")
    if clean_path:
        return f"https://github.com/{source}/tree/{ref or 'HEAD'}/{clean_path}"
    if ref:
        return f"https://github.com/{source}/tree/{ref}"
    return f"https://github.com/{source}"


def _slug(v: str) -> str:
    return re.sub(r"[\s_]+", "-", v.strip().lower())


def skill_dir_priority_rank(sdir: str) -> tuple[int, int, str]:
    if not sdir:
        return (len(_PRIO), 0, "")
    par = "" if (p := str(PurePosixPath(sdir).parent)) == "." else p
    if par in _PRIO:
        return (_PRIO.index(par), 0, sdir)
    return (len(_PRIO) + 1, len(PurePosixPath(sdir).parts), sdir)


def _matches_subpath(sdir: str, subpath: str | None) -> bool:
    if subpath is None:
        return True
    if subpath == "":
        return sdir == ""
    return sdir == subpath or sdir.startswith(f"{subpath}/")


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


@dataclass
class _TarScanResult:
    candidates: list[_Cand]
    buffered: dict[str, bytes | None]
    unsafe: list[str]
    seen_dirs: set[str]
    rel_paths: list[str]


def _scan_tar_stream(
    fileobj: BinaryIO,
    *,
    source: str,
    early_skill_id: str | None = None,
    subpath: str | None = None,
    buffer_non_md: bool = True,
    stop_event: threading.Event | None = None,
) -> _TarScanResult:
    tgt = (
        early_skill_id.strip()
        if isinstance(early_skill_id, str) and early_skill_id.strip()
        else None
    )
    ntgt = _slug(tgt) if tgt else None
    clean_sub = _validate_subpath(subpath)
    buffered: dict[str, bytes | None] = {}
    unsafe: list[str] = []
    seen_dirs: set[str] = set()
    cands: list[_Cand] = []
    rel_paths: list[str] = []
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
                rel_paths.append(rel)
                p = PurePosixPath(rel)
                is_md, par = p.name == "SKILL.md", ("" if str(p.parent) == "." else str(p.parent))
                if not is_md and not buffer_non_md:
                    continue
                is_prio = True
                if is_md:
                    seen_dirs.add(par)
                else:
                    anc = p.parts[:-1]
                    is_prio = (
                        not anc
                        or anc[0] in {"skills", ".agents", ".claude"}
                        or (clean_sub is not None and _matches_subpath(par, clean_sub))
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
                            and clean_sub is None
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
        raise DomainError(f"No SKILL.md found in '{source}'.", 404, "SKILL_NOT_FOUND")
    cands.sort(key=lambda c: skill_dir_priority_rank(c[0]))
    if not cands:
        raise DomainError(f"No valid SKILL.md in '{source}'.", 400, "INVALID_SKILL_METADATA")
    return _TarScanResult(
        candidates=cands,
        buffered=buffered,
        unsafe=unsafe,
        seen_dirs=seen_dirs,
        rel_paths=rel_paths,
    )


def _match_candidate(cands: list[_Cand], token: str) -> _Cand | None:
    def _find(slug: bool) -> _Cand | None:
        fn = _slug if slug else str
        target = fn(token)
        return next(
            (
                c
                for c in cands
                if target in {fn(c[0]), fn(PurePosixPath(c[0]).name), fn(c[1].name)}
            ),
            None,
        )

    return _find(False) or _find(True)


def _select_candidate(
    cands: list[_Cand], *, skill_id: str | None, repo: str, source: str
) -> _Cand:
    if skill_id and (t := skill_id.strip()):
        if m := _match_candidate(cands, t):
            return m
        raise DomainError(f"Skill '{t}' not found in '{source}'.", 404, "SKILL_NOT_FOUND")
    if len(cands) == 1:
        return cands[0]
    if m := _match_candidate(cands, repo):
        return m
    raise DomainError(f"Multiple skills in '{source}'.", 400, "AMBIGUOUS_SKILL_SOURCE")


def _materialize_candidate(
    cand: _Cand,
    scan: _TarScanResult,
    *,
    src: str,
    explicit_id: str | None = None,
    origin_url: str | None = None,
) -> ExtractedSkillPackage:
    sel_dir, fm, sel_md = cand
    fm_mod.validate_skill_name(fm.name)
    pfx = f"{sel_dir}/" if sel_dir else ""
    if any((u == sel_dir or u.startswith(pfx)) if pfx else True for u in scan.unsafe):
        fail_skill_operation(
            "Disallowed member.", 400, "UNSAFE_SKILL_ARCHIVE", "skills.archive_rejected"
        )
    files: dict[str, bytes] = {}
    total_bytes = 0
    for rel, raw_b in sorted(scan.buffered.items()):
        if pfx and not rel.startswith(pfx):
            continue
        if len(files) >= MAX_SKILL_FILE_COUNT:
            raise DomainError("Exceeds max file count.", 413, "SKILL_TOO_MANY_FILES")
        if raw_b is None or total_bytes + len(raw_b) > MAX_EXTRACTED_BYTES:
            raise DomainError("Exceeds max extracted size.", 413, "SKILL_TOO_LARGE")
        total_bytes += len(raw_b)
        files[rel[len(pfx) :]] = raw_b
    rid = explicit_id or (PurePosixPath(sel_dir).name if sel_dir else fm.name)
    return ExtractedSkillPackage(
        src, rid, fm.name, fm.description, fm.license, fm.compatibility, sel_md, files, origin_url
    )


def list_skills_in_tar_stream(
    fileobj: BinaryIO,
    *,
    source: str,
    subpath: str | None = None,
    stop_event: threading.Event | None = None,
) -> list[DiscoveredSkillRecord]:
    src = validate_github_source(source)
    clean_sub = _validate_subpath(subpath)
    scan = _scan_tar_stream(
        fileobj, source=src, subpath=clean_sub, buffer_non_md=False, stop_event=stop_event
    )
    filtered = [c for c in scan.candidates if _matches_subpath(c[0], clean_sub)]
    if not filtered:
        raise DomainError(
            f"No SKILL.md found under '{clean_sub}' in '{src}'.", 404, "SKILL_NOT_FOUND"
        )
    out: list[DiscoveredSkillRecord] = []
    seen_names: set[str] = set()
    for sdir, fm, md in filtered:
        if fm.name in seen_names:
            continue
        seen_names.add(fm.name)
        pfx = f"{sdir}/" if sdir else ""
        fcount = (
            sum(1 for r in scan.rel_paths if r.startswith(pfx))
            if pfx
            else len(scan.rel_paths)
        )
        sid = PurePosixPath(sdir).name if sdir else fm.name
        out.append(
            DiscoveredSkillRecord(
                skill_id=sid,
                name=fm.name,
                description=fm.description,
                path=sdir or ".",
                license=fm.license,
                compatibility=fm.compatibility,
                file_count=max(1, fcount),
                content=md,
            )
        )
    return out


def extract_skills_from_tar_stream(
    fileobj: BinaryIO,
    *,
    source: str,
    skill_ids: Sequence[str] | None = None,
    subpath: str | None = None,
    ref: str | None = None,
    stop_event: threading.Event | None = None,
) -> list[ExtractedSkillPackage]:
    src = validate_github_source(source)
    clean_sub = _validate_subpath(subpath)
    requested = [s.strip() for s in (skill_ids or ()) if isinstance(s, str) and s.strip()]
    early = requested[0] if len(requested) == 1 and clean_sub is None else None
    scan = _scan_tar_stream(
        fileobj,
        source=src,
        early_skill_id=early,
        subpath=clean_sub,
        buffer_non_md=True,
        stop_event=stop_event,
    )
    filtered = [c for c in scan.candidates if _matches_subpath(c[0], clean_sub)]
    if not filtered:
        raise DomainError(
            f"No SKILL.md found under '{clean_sub}' in '{src}'.", 404, "SKILL_NOT_FOUND"
        )
    selected: list[tuple[_Cand, str | None]] = []
    if requested:
        picked_dirs: set[str] = set()
        for token in requested:
            cand = _match_candidate(filtered, token)
            if cand is None:
                raise DomainError(
                    f"Skill '{token}' not found in '{src}'.", 404, "SKILL_NOT_FOUND"
                )
            if cand[0] not in picked_dirs:
                picked_dirs.add(cand[0])
                selected.append((cand, token if "/" not in token else None))
    elif len(filtered) == 1:
        selected.append((filtered[0], None))
    else:
        raise DomainError(
            f"Multiple skills found in '{src}'; select one or more skills to install.",
            400,
            "AMBIGUOUS_SKILL_SOURCE",
            {"skills": [c[1].name for c in filtered]},
        )
    return [
        _materialize_candidate(
            cand,
            scan,
            src=src,
            explicit_id=exp_id,
            origin_url=build_github_origin_url(src, ref=ref, path=cand[0]),
        )
        for cand, exp_id in selected
    ]


def extract_skill_from_tar_stream(
    fileobj: BinaryIO,
    *,
    source: str,
    skill_id: str | None = None,
    subpath: str | None = None,
    ref: str | None = None,
    is_github_url: bool = False,
    stop_event: threading.Event | None = None,
) -> ExtractedSkillPackage:
    src = validate_github_source(source)
    tgt = skill_id.strip() if isinstance(skill_id, str) and skill_id.strip() else None
    clean_sub = _validate_subpath(subpath)
    scan = _scan_tar_stream(
        fileobj,
        source=src,
        early_skill_id=tgt,
        subpath=clean_sub,
        buffer_non_md=True,
        stop_event=stop_event,
    )
    filtered = [c for c in scan.candidates if _matches_subpath(c[0], clean_sub)]
    if not filtered:
        raise DomainError(
            f"No SKILL.md found under '{clean_sub}' in '{src}'.", 404, "SKILL_NOT_FOUND"
        )
    cand = _select_candidate(
        filtered, skill_id=None if (clean_sub is not None and len(filtered) == 1) else tgt,
        repo=src.split("/", 1)[1], source=src,
    )
    origin = build_github_origin_url(src, ref=ref, path=cand[0]) if is_github_url else None
    return _materialize_candidate(cand, scan, src=src, explicit_id=tgt, origin_url=origin)


def extract_skill_from_tar_bytes(
    archive_bytes: bytes, *, source: str, skill_id: str | None = None
) -> ExtractedSkillPackage:
    return extract_skill_from_tar_stream(
        io.BytesIO(archive_bytes), source=source, skill_id=skill_id
    )


async def _pump_tar_response[T](
    resp: httpx.Response, worker: Callable[[BinaryIO, threading.Event], T]
) -> T:
    q: queue.Queue[bytes | BaseException | None] = queue.Queue(maxsize=16)
    stop = threading.Event()
    reader = _StreamChunkReader(q, stop)

    def _run() -> T:
        with reader:
            return worker(reader, stop)  # type: ignore[arg-type]

    fut = asyncio.get_running_loop().run_in_executor(None, _run)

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


async def pump_archive_response(
    resp: httpx.Response,
    source: str,
    skill_id: str | None,
    *,
    subpath: str | None = None,
    ref: str | None = None,
    is_github_url: bool = False,
) -> ExtractedSkillPackage:
    return await _pump_tar_response(
        resp,
        lambda reader, stop: extract_skill_from_tar_stream(
            reader,
            source=source,
            skill_id=skill_id,
            subpath=subpath,
            ref=ref,
            is_github_url=is_github_url,
            stop_event=stop,
        ),
    )


async def pump_archive_inspect_response(
    resp: httpx.Response, source: str, *, subpath: str | None = None
) -> list[DiscoveredSkillRecord]:
    return await _pump_tar_response(
        resp,
        lambda reader, stop: list_skills_in_tar_stream(
            reader, source=source, subpath=subpath, stop_event=stop
        ),
    )


async def pump_archive_batch_response(
    resp: httpx.Response,
    source: str,
    *,
    skill_ids: Sequence[str] | None = None,
    subpath: str | None = None,
    ref: str | None = None,
) -> list[ExtractedSkillPackage]:
    return await _pump_tar_response(
        resp,
        lambda reader, stop: extract_skills_from_tar_stream(
            reader,
            source=source,
            skill_ids=skill_ids,
            subpath=subpath,
            ref=ref,
            stop_event=stop,
        ),
    )
