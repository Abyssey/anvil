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
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import BinaryIO, NoReturn, Protocol
from urllib.parse import urlparse

import httpx

from backend.app.domains.skills import entities as e
from backend.app.domains.skills import frontmatter as fm_mod
from backend.app.shared.errors import DomainError

SKILLS_SH_BASE_URL, CODELOAD_BASE_URL = "http://skills.sh", "https://codeload.github.com"
logger = logging.getLogger(__name__)
_rmax = os.environ.get("SKILLS_MAX_ARCHIVE_BYTES", "").strip()
MAX_ARCHIVE_BYTES = int(_rmax) if _rmax.isdigit() and int(_rmax) > 0 else 512 * 1024**2
MAX_EXTRACTED_BYTES, MAX_SKILL_FILE_COUNT = 10 * 1024**2, 200
MAX_TOTAL_BUFFERED_BYTES, MAX_ARCHIVE_MEMBERS, _NON_PRIO_CAP = 32 * 1024**2, 10_000, 16 * 1024**2
_GITHUB_SOURCE_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
_VALID_TABS = frozenset({"all-time", "trending", "hot"})
_HOSTS = frozenset({"github.com", "www.github.com", "skills.sh", "www.skills.sh"})
_SKIP_DIRS = frozenset({".git", "node_modules", "dist", "build", "__pycache__"})
_PRIO = (
    "skills", "skills/.curated", "skills/.experimental",
    "skills/.system", ".agents/skills", ".claude/skills",
)
_Cand = tuple[str, fm_mod.ParsedSkillFrontmatter, str]

def _fail(
    msg: str, status: int, code: str, event: str = "", *,
    stop: threading.Event | None = None, cause: BaseException | None = None, **kw: object,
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
_Pkg, _Prev = ExtractedSkillPackage, e.SkillPreview
class SkillsRegistryProtocol(Protocol):
    async def browse(self, tab: e.CatalogTab = "all-time", page: int = 0) -> e.SkillCatalogPage: ...
    async def search(self, query: str, limit: int = 20) -> list[e.RemoteSkillSummary]: ...
    async def fetch_skill_archive(self, source: str, skill_id: str | None = None) -> _Pkg: ...
    async def preview_remote_skill(self, source: str, skill_id: str | None = None) -> _Prev: ...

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
        len(p) == 3 and c[0] not in "./" and not (set(p) & {".", ".."})
        and not (set(c) & {"?", "#"}) and _GITHUB_SOURCE_RE.fullmatch(f"{p[0]}/{p[1]}")
    ):
        return f"{p[0]}/{p[1]}", exp or p[2]
    return c, exp
def _slug(v: str) -> str:
    return re.sub(r"[\s_]+", "-", v.strip().lower())
def _prio_rank(sdir: str) -> tuple[int, int, str]:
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
                    None if (self._stop.is_set() and self._q.empty())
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

def _select_candidate(cands: list[_Cand], *, skill_id: str | None, repo: str, source: str) -> _Cand:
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
    fileobj: BinaryIO, *, source: str,
    skill_id: str | None = None, stop_event: threading.Event | None = None,
) -> _Pkg:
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
                    _fail("Too many archive members.", 413, "SKILL_TOO_LARGE", stop=stop_event)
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
                        not anc or anc[0] in {"skills", ".agents", ".claude"}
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
                            tgt and par and _prio_rank(par)[0] == 0
                            and tgt in {PurePosixPath(par).name, fm.name}
                        ):
                            early_dir = par
                else:
                    total_buf += len(data)
                    if total_buf > MAX_TOTAL_BUFFERED_BYTES:
                        _fail("Buffered cap exceeded.", 413, "SKILL_TOO_LARGE", stop=stop_event)
                    if not is_prio:
                        non_prio += len(data)
    except DomainError:
        raise
    except (tarfile.TarError, OSError, EOFError) as exc:
        _fail("Corrupt archive.", 400, "INVALID_SKILL_ARCHIVE", "skills.archive_corrupt", cause=exc)
    if not seen_dirs:
        if unsafe:
            raise DomainError("Disallowed symlink or special file.", 400, "UNSAFE_SKILL_ARCHIVE")
        raise DomainError(f"No SKILL.md found in '{src}'.", 404, "SKILL_NOT_FOUND")
    cands.sort(key=lambda c: _prio_rank(c[0]))
    if not cands:
        raise DomainError(f"No valid SKILL.md in '{src}'.", 400, "INVALID_SKILL_METADATA")
    sel_dir, fm, sel_md = _select_candidate(
        cands, skill_id=skill_id, repo=src.split("/", 1)[1], source=src
    )
    fm_mod.validate_skill_name(fm.name)
    pfx = f"{sel_dir}/" if sel_dir else ""
    if any((u == sel_dir or u.startswith(pfx)) if pfx else True for u in unsafe):
        _fail("Disallowed member.", 400, "UNSAFE_SKILL_ARCHIVE", "skills.archive_rejected")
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
    return _Pkg(src, rid, fm.name, fm.description, fm.license, fm.compatibility, sel_md, files)
def extract_skill_from_tar_bytes(
    archive_bytes: bytes, *, source: str, skill_id: str | None = None
) -> _Pkg:
    buf = io.BytesIO(archive_bytes)
    return extract_skill_from_tar_stream(buf, source=source, skill_id=skill_id)
def _opt_int(v: object) -> int | None:
    return int(v) if isinstance(v, int | float) and not isinstance(v, bool) else None
def _parse_remote_skill(item: Mapping[str, object]) -> e.RemoteSkillSummary | None:
    src = str(item.get("source") or "").strip()
    sid = str(item.get("skillId") or item.get("skill_id") or "").strip()
    if not src or not sid:
        return None
    w = item.get("weeklyInstalls")
    weekly = [n for x in w if (n := _opt_int(x)) is not None] if isinstance(w, list) else []
    return e.RemoteSkillSummary(
        id=str(item.get("id") or f"{src}/{sid}").strip(), source=src, skill_id=sid,
        name=str(item.get("name") or sid).strip(), installs=_opt_int(item.get("installs")) or 0,
        is_official=bool(item.get("isOfficial", False)), weekly_installs=weekly,
        installs_yesterday=_opt_int(item.get("installsYesterday")),
        change=_opt_int(item.get("change")),
    )
async def _pump_archive(resp: httpx.Response, src: str, sid: str | None) -> _Pkg:
    q: queue.Queue[bytes | BaseException | None] = queue.Queue(maxsize=16)
    stop = threading.Event()
    reader = _StreamChunkReader(q, stop)
    def _worker() -> _Pkg:
        with reader:
            return extract_skill_from_tar_stream(
                reader, source=src, skill_id=sid, stop_event=stop  # type: ignore[arg-type]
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

class SkillsShClient:
    def __init__(
        self, *, skills_sh_base_url: str | None = None, codeload_base_url: str | None = None,
        verify_ssl: bool = False, timeout: float = 20.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        es = os.environ.get("SKILLS_SH_BASE_URL", "").strip()
        ec = os.environ.get("SKILLS_CODELOAD_BASE_URL", "").strip()
        ev = os.environ.get("SKILLS_VERIFY_SSL", "").strip().lower()
        self._skills_sh_base_url = (skills_sh_base_url or es or SKILLS_SH_BASE_URL).rstrip("/")
        self._codeload_base_url = (codeload_base_url or ec or CODELOAD_BASE_URL).rstrip("/")
        self._allow_scheme_fallback = skills_sh_base_url is None and not es
        self._verify_ssl = True if ev in {"1", "true", "yes"} else verify_ssl
        self._timeout, self._transport = timeout, transport
    def _client(self, *, archive: bool = False) -> httpx.AsyncClient:
        c, rd = min(self._timeout, 10.0 if archive else 5.0), (
            max(self._timeout, 60.0) if archive else self._timeout
        )
        t = httpx.Timeout(c, read=rd, write=10.0, pool=10.0)
        return httpx.AsyncClient(
            trust_env=False, verify=self._verify_ssl, follow_redirects=True,
            timeout=t, transport=self._transport,
        )
    async def _fetch_catalog(
        self, op: str, path: str, *, params: Mapping[str, str] | None = None, strict: bool = False
    ) -> tuple[list[e.RemoteSkillSummary], Mapping[str, object]]:
        base = self._skills_sh_base_url
        urls = [f"{base}{path}"]
        if self._allow_scheme_fallback and base.startswith(("http://", "https://")):
            scheme = "https://" if base.startswith("http://") else "http://"
            urls.append(f"{scheme}{base.split('://', 1)[1]}{path}")
        resp: httpx.Response | None = None
        async with self._client() as client:
            for idx, u in enumerate(urls):
                try:
                    resp = await client.get(u, params=params)
                    break
                except httpx.HTTPError as exc:
                    if idx == len(urls) - 1:
                        _fail(
                            f"skills.sh down: {exc}", 502, "SKILLS_REGISTRY_UNAVAILABLE",
                            "skills.registry_unavailable", cause=exc, operation=op,
                        )
        assert resp is not None
        if resp.status_code != 200:
            _fail("Registry error.", 502, "SKILLS_REGISTRY_ERROR", "skills.registry_http_error")
        try:
            data = resp.json()
        except ValueError as exc:
            raise DomainError("Non-JSON skills.sh response.", 502, "SKILLS_REGISTRY_ERROR") from exc
        if not isinstance(data, Mapping):
            if strict:
                raise DomainError("Invalid skills.sh response.", 502, "SKILLS_REGISTRY_ERROR")
            return [], {}
        raw = data.get("skills")
        return [
            s for x in (raw if isinstance(raw, list) else ())
            if isinstance(x, Mapping) and (s := _parse_remote_skill(x))
        ], data
    async def browse(self, tab: e.CatalogTab = "all-time", page: int = 0) -> e.SkillCatalogPage:
        if tab not in _VALID_TABS:
            raise DomainError(f"Invalid catalog tab '{tab}'.", 400, "INVALID_CATALOG_TAB")
        if page < 0:
            raise DomainError("Catalog page must be >= 0.", 400, "INVALID_CATALOG_PAGE")
        skills, data = await self._fetch_catalog("browse", f"/api/skills/{tab}/{page}", strict=True)
        return e.SkillCatalogPage(
            tab=tab, page=page,
            total=len(skills) if (tot := _opt_int(data.get("total"))) is None else tot,
            has_more=bool(data.get("hasMore", False)), skills=skills,
        )
    async def search(self, query: str, limit: int = 20) -> list[e.RemoteSkillSummary]:
        if len(clean_q := query.strip()) < 2:
            raise DomainError("Search query must be >= 2 characters.", 400, "INVALID_SEARCH_QUERY")
        lim = max(1, min(limit, 100))
        p = {"q": clean_q, "limit": str(lim)}
        return (await self._fetch_catalog("search", "/api/search", params=p))[0][:lim]
    async def fetch_skill_archive(self, source: str, skill_id: str | None = None) -> _Pkg:
        norm_src, norm_sid = normalize_skill_source_input(source, skill_id)
        src = validate_github_source(norm_src)
        owner, repo = src.split("/", 1)
        url = f"{self._codeload_base_url}/{owner}/{repo}/tar.gz/HEAD"
        try:
            async with self._client(archive=True) as client, client.stream("GET", url) as resp:
                if resp.status_code == 404:
                    raise DomainError(f"Repo '{src}' not found.", 404, "SKILL_REPO_NOT_FOUND")
                if resp.status_code != 200:
                    _fail("HTTP", 502, "SKILL_DOWNLOAD_FAILED", "skills.archive_download_failed")
                cl = resp.headers.get("Content-Length")
                if cl and cl.isdigit() and int(cl) > MAX_ARCHIVE_BYTES:
                    raise DomainError("Archive exceeds max cap.", 413, "SKILL_ARCHIVE_TOO_LARGE")
                return await _pump_archive(resp, src, norm_sid)
        except DomainError:
            raise
        except httpx.HTTPError as exc:
            _fail(
                "Download error.", 502, "SKILL_DOWNLOAD_FAILED",
                "skills.archive_download_error", cause=exc,
            )
    async def preview_remote_skill(self, source: str, skill_id: str | None = None) -> _Prev:
        p = await self.fetch_skill_archive(source, skill_id)
        return e.SkillPreview(
            source=p.source, skill_id=p.skill_id, name=p.name, description=p.description,
            content=p.skill_md, license=p.license, compatibility=p.compatibility,
            files=sorted(p.files),
        )
