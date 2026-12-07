"""HTTP client for skills.sh catalog discovery and direct GitHub skill downloads."""

from __future__ import annotations

import os
from collections.abc import Awaitable, Callable, Mapping, Sequence
from pathlib import PurePosixPath
from typing import Protocol

import httpx

from backend.app.domains.skills import entities as e
from backend.app.domains.skills import frontmatter as fm_mod
from backend.app.domains.skills.archive_extractor import (
    MAX_ARCHIVE_BYTES,
    MAX_ARCHIVE_MEMBERS,
    MAX_EXTRACTED_BYTES,
    MAX_SKILL_FILE_COUNT,
    MAX_TOTAL_BUFFERED_BYTES,
    DiscoveredSkillRecord,
    ExtractedSkillPackage,
    ParsedSkillSource,
    build_github_origin_url,
    extract_skill_from_tar_bytes,
    extract_skill_from_tar_stream,
    fail_skill_operation,
    normalize_skill_source_input,
    parse_skill_source,
    pump_archive_batch_response,
    pump_archive_inspect_response,
    pump_archive_response,
    validate_github_source,
)
from backend.app.shared.errors import DomainError

__all__ = [
    "CODELOAD_BASE_URL",
    "MAX_ARCHIVE_BYTES",
    "MAX_ARCHIVE_MEMBERS",
    "MAX_EXTRACTED_BYTES",
    "MAX_SKILL_FILE_COUNT",
    "MAX_TOTAL_BUFFERED_BYTES",
    "RAW_GITHUB_BASE_URL",
    "SKILLS_SH_BASE_URL",
    "DiscoveredSkillRecord",
    "ExtractedSkillPackage",
    "ParsedSkillSource",
    "SkillsRegistryProtocol",
    "SkillsShClient",
    "extract_skill_from_tar_bytes",
    "extract_skill_from_tar_stream",
    "normalize_skill_source_input",
    "parse_skill_source",
    "validate_github_source",
]

SKILLS_SH_BASE_URL = "http://skills.sh"
CODELOAD_BASE_URL = "https://codeload.github.com"
RAW_GITHUB_BASE_URL = "https://raw.githubusercontent.com"
_VALID_TABS = frozenset({"all-time", "trending", "hot"})


class SkillsRegistryProtocol(Protocol):
    async def browse(self, tab: e.CatalogTab = "all-time", page: int = 0) -> e.SkillCatalogPage: ...
    async def search(self, query: str, limit: int = 20) -> list[e.RemoteSkillSummary]: ...
    async def fetch_skill_archive(
        self, source: str, skill_id: str | None = None
    ) -> ExtractedSkillPackage: ...
    async def preview_remote_skill(
        self, source: str, skill_id: str | None = None
    ) -> e.SkillPreview: ...
    async def inspect_github_url(self, url: str) -> e.GitHubInspectResponse: ...
    async def fetch_github_skills(
        self, url: str, skill_ids: Sequence[str] | None = None
    ) -> tuple[str, str | None, list[ExtractedSkillPackage]]: ...


def _opt_int(v: object) -> int | None:
    return int(v) if isinstance(v, int | float) and not isinstance(v, bool) else None


def _parse_remote_skill(remote_entry: Mapping[str, object]) -> e.RemoteSkillSummary | None:
    src = str(remote_entry.get("source") or "").strip()
    skill_id = str(remote_entry.get("skillId") or remote_entry.get("skill_id") or "").strip()
    if not src or not skill_id:
        return None
    raw_weekly = remote_entry.get("weeklyInstalls")
    weekly = (
        [n for x in raw_weekly if (n := _opt_int(x)) is not None]
        if isinstance(raw_weekly, list)
        else []
    )
    return e.RemoteSkillSummary(
        id=str(remote_entry.get("id") or f"{src}/{skill_id}").strip(),
        source=src,
        skill_id=skill_id,
        name=str(remote_entry.get("name") or skill_id).strip(),
        installs=_opt_int(remote_entry.get("installs")) or 0,
        is_official=bool(remote_entry.get("isOfficial", False)),
        weekly_installs=weekly,
        installs_yesterday=_opt_int(remote_entry.get("installsYesterday")),
        change=_opt_int(remote_entry.get("change")),
    )


def _ref_candidates(parsed: ParsedSkillSource) -> list[tuple[str, str | None]]:
    """Generate (ref, subpath) candidates to handle branch names containing '/'."""
    if not parsed.ref:
        return [("HEAD", parsed.subpath)]
    cands: list[tuple[str, str | None]] = [(parsed.ref, parsed.subpath)]
    if parsed.subpath:
        parts = parsed.subpath.split("/")
        cur_ref = parsed.ref
        for idx in range(min(2, len(parts))):
            cur_ref = f"{cur_ref}/{parts[idx]}"
            rem = "/".join(parts[idx + 1 :])
            cands.append((cur_ref, rem if rem else None))
    return cands


class SkillsShClient:
    """Async HTTP client for browsing skills.sh and streaming GitHub tarballs/raw files."""

    def __init__(
        self,
        *,
        skills_sh_base_url: str | None = None,
        codeload_base_url: str | None = None,
        raw_github_base_url: str | None = None,
        verify_ssl: bool = False,
        timeout: float = 20.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        es = os.environ.get("SKILLS_SH_BASE_URL", "").strip()
        ec = os.environ.get("SKILLS_CODELOAD_BASE_URL", "").strip()
        er = os.environ.get("SKILLS_RAW_GITHUB_BASE_URL", "").strip()
        ev = os.environ.get("SKILLS_VERIFY_SSL", "").strip().lower()
        self._skills_sh_base_url = (skills_sh_base_url or es or SKILLS_SH_BASE_URL).rstrip("/")
        self._codeload_base_url = (codeload_base_url or ec or CODELOAD_BASE_URL).rstrip("/")
        self._raw_github_base_url = (raw_github_base_url or er or RAW_GITHUB_BASE_URL).rstrip("/")
        self._allow_scheme_fallback = skills_sh_base_url is None and not es
        self._verify_ssl = True if ev in {"1", "true", "yes"} else verify_ssl
        self._timeout, self._transport = timeout, transport

    def _client(self, *, archive: bool = False) -> httpx.AsyncClient:
        c, rd = (
            min(self._timeout, 10.0 if archive else 5.0),
            max(self._timeout, 60.0) if archive else self._timeout,
        )
        t = httpx.Timeout(c, read=rd, write=10.0, pool=10.0)
        return httpx.AsyncClient(
            trust_env=False,
            verify=self._verify_ssl,
            follow_redirects=True,
            timeout=t,
            transport=self._transport,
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
                        fail_skill_operation(
                            f"skills.sh down: {exc}",
                            502,
                            "SKILLS_REGISTRY_UNAVAILABLE",
                            "skills.registry_unavailable",
                            cause=exc,
                            operation=op,
                        )
        assert resp is not None
        if resp.status_code != 200:
            fail_skill_operation(
                "Registry error.", 502, "SKILLS_REGISTRY_ERROR", "skills.registry_http_error"
            )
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
            s
            for x in (raw if isinstance(raw, list) else ())
            if isinstance(x, Mapping) and (s := _parse_remote_skill(x))
        ], data

    async def browse(self, tab: e.CatalogTab = "all-time", page: int = 0) -> e.SkillCatalogPage:
        if tab not in _VALID_TABS:
            raise DomainError(f"Invalid catalog tab '{tab}'.", 400, "INVALID_CATALOG_TAB")
        if page < 0:
            raise DomainError("Catalog page must be >= 0.", 400, "INVALID_CATALOG_PAGE")
        skills, data = await self._fetch_catalog("browse", f"/api/skills/{tab}/{page}", strict=True)
        return e.SkillCatalogPage(
            tab=tab,
            page=page,
            total=len(skills) if (tot := _opt_int(data.get("total"))) is None else tot,
            has_more=bool(data.get("hasMore", False)),
            skills=skills,
        )

    async def search(self, query: str, limit: int = 20) -> list[e.RemoteSkillSummary]:
        if len(clean_q := query.strip()) < 2:
            raise DomainError("Search query must be >= 2 characters.", 400, "INVALID_SEARCH_QUERY")
        lim = max(1, min(limit, 100))
        p = {"q": clean_q, "limit": str(lim)}
        return (await self._fetch_catalog("search", "/api/search", params=p))[0][:lim]

    async def _fetch_raw_skill_package(self, parsed: ParsedSkillSource) -> ExtractedSkillPackage:
        assert parsed.raw_url is not None
        src = validate_github_source(parsed.source)
        raw_url = parsed.raw_url
        if self._raw_github_base_url != RAW_GITHUB_BASE_URL:
            raw_url = raw_url.replace(RAW_GITHUB_BASE_URL, self._raw_github_base_url, 1)
        try:
            async with self._client() as client, client.stream("GET", raw_url) as resp:
                if resp.status_code == 404:
                    raise DomainError(
                        f"SKILL.md not found at '{parsed.raw_url}'.", 404, "SKILL_NOT_FOUND"
                    )
                if resp.status_code != 200:
                    fail_skill_operation(
                        "Raw SKILL.md download failed.",
                        502,
                        "SKILL_DOWNLOAD_FAILED",
                        "skills.raw_download_failed",
                    )
                buf = bytearray()
                async for chunk in resp.aiter_bytes(chunk_size=16384):
                    buf.extend(chunk)
                    if len(buf) > fm_mod.MAX_SKILL_FILE_SIZE:
                        raise DomainError("SKILL.md exceeds max size.", 413, "SKILL_TOO_LARGE")
                raw_bytes = bytes(buf)
        except DomainError:
            raise
        except httpx.HTTPError as exc:
            fail_skill_operation(
                "Download error.",
                502,
                "SKILL_DOWNLOAD_FAILED",
                "skills.raw_download_error",
                cause=exc,
            )
        try:
            txt = raw_bytes.decode("utf-8")
            fm = fm_mod.parse_skill_frontmatter(txt, strict_name=True)
            fm_mod.validate_skill_name(fm.name)
        except (UnicodeDecodeError, ValueError) as exc:
            raise DomainError(f"Invalid SKILL.md: {exc}", 400, "INVALID_SKILL_METADATA") from exc
        sid = parsed.skill_id or (PurePosixPath(parsed.subpath).name if parsed.subpath else fm.name)
        return ExtractedSkillPackage(
            source=src,
            skill_id=sid,
            name=fm.name,
            description=fm.description,
            license=fm.license,
            compatibility=fm.compatibility,
            skill_md=txt,
            files={"SKILL.md": raw_bytes},
            origin_url=parsed.raw_url,
        )

    async def _stream_github_tarball[T](
        self,
        parsed: ParsedSkillSource,
        consumer: Callable[[httpx.Response, str, str | None, str | None], Awaitable[T]],
    ) -> T:
        src = validate_github_source(parsed.source)
        owner, repo = src.split("/", 1)
        candidates = _ref_candidates(parsed)
        try:
            async with self._client(archive=True) as client:
                for idx, (ref_tok, sub) in enumerate(candidates):
                    url = f"{self._codeload_base_url}/{owner}/{repo}/tar.gz/{ref_tok}"
                    async with client.stream("GET", url) as resp:
                        if resp.status_code == 404:
                            if idx < len(candidates) - 1:
                                continue
                            raise DomainError(
                                f"Repo '{src}' (ref '{ref_tok}') not found.",
                                404,
                                "SKILL_REPO_NOT_FOUND",
                            )
                        if resp.status_code != 200:
                            fail_skill_operation(
                                "HTTP",
                                502,
                                "SKILL_DOWNLOAD_FAILED",
                                "skills.archive_download_failed",
                            )
                        cl = resp.headers.get("Content-Length")
                        if cl and cl.isdigit() and int(cl) > MAX_ARCHIVE_BYTES:
                            raise DomainError(
                                "Archive exceeds max cap.", 413, "SKILL_ARCHIVE_TOO_LARGE"
                            )
                        resolved_ref = None if ref_tok == "HEAD" else ref_tok
                        return await consumer(resp, src, resolved_ref, sub)
        except DomainError:
            raise
        except httpx.HTTPError as exc:
            fail_skill_operation(
                "Download error.",
                502,
                "SKILL_DOWNLOAD_FAILED",
                "skills.archive_download_error",
                cause=exc,
            )
        raise DomainError(f"Repo '{src}' not found.", 404, "SKILL_REPO_NOT_FOUND")

    async def fetch_skill_archive(
        self, source: str, skill_id: str | None = None
    ) -> ExtractedSkillPackage:
        parsed = parse_skill_source(source, skill_id)
        if parsed.raw_url:
            return await self._fetch_raw_skill_package(parsed)

        async def _consume(
            resp: httpx.Response, src: str, resolved_ref: str | None, sub: str | None
        ) -> ExtractedSkillPackage:
            return await pump_archive_response(
                resp,
                src,
                parsed.skill_id,
                subpath=sub,
                ref=resolved_ref,
                is_github_url=parsed.is_github_url,
            )

        return await self._stream_github_tarball(parsed, _consume)

    async def inspect_github_url(self, url: str) -> e.GitHubInspectResponse:
        parsed = parse_skill_source(url)
        src = validate_github_source(parsed.source)
        if parsed.raw_url:
            pkg = await self._fetch_raw_skill_package(parsed)
            return e.GitHubInspectResponse(
                source=src,
                ref=parsed.ref,
                subpath=parsed.subpath,
                repo_url=parsed.raw_url,
                skills=[
                    e.GitHubDiscoveredSkill(
                        skill_id=pkg.skill_id,
                        name=pkg.name,
                        description=pkg.description,
                        path=parsed.subpath or ".",
                        license=pkg.license,
                        compatibility=pkg.compatibility,
                        file_count=1,
                        content=pkg.skill_md,
                    )
                ],
            )

        async def _consume(
            resp: httpx.Response, s: str, resolved_ref: str | None, sub: str | None
        ) -> e.GitHubInspectResponse:
            records = await pump_archive_inspect_response(resp, s, subpath=sub)
            return e.GitHubInspectResponse(
                source=s,
                ref=resolved_ref,
                subpath=sub,
                repo_url=build_github_origin_url(s, ref=resolved_ref, path=sub or ""),
                skills=[
                    e.GitHubDiscoveredSkill(
                        skill_id=r.skill_id,
                        name=r.name,
                        description=r.description,
                        path=r.path,
                        license=r.license,
                        compatibility=r.compatibility,
                        file_count=r.file_count,
                        content=r.content,
                    )
                    for r in records
                ],
            )

        return await self._stream_github_tarball(parsed, _consume)

    async def fetch_github_skills(
        self, url: str, skill_ids: Sequence[str] | None = None
    ) -> tuple[str, str | None, list[ExtractedSkillPackage]]:
        parsed = parse_skill_source(url)
        src = validate_github_source(parsed.source)
        if parsed.raw_url:
            pkg = await self._fetch_raw_skill_package(parsed)
            return src, parsed.ref, [pkg]

        eff_ids = list(skill_ids) if skill_ids else ([parsed.skill_id] if parsed.skill_id else None)

        async def _consume(
            resp: httpx.Response, s: str, resolved_ref: str | None, sub: str | None
        ) -> tuple[str, str | None, list[ExtractedSkillPackage]]:
            pkgs = await pump_archive_batch_response(
                resp, s, skill_ids=eff_ids, subpath=sub, ref=resolved_ref
            )
            return s, resolved_ref, pkgs

        return await self._stream_github_tarball(parsed, _consume)

    async def preview_remote_skill(
        self, source: str, skill_id: str | None = None
    ) -> e.SkillPreview:
        p = await self.fetch_skill_archive(source, skill_id)
        return e.SkillPreview(
            source=p.source,
            skill_id=p.skill_id,
            name=p.name,
            description=p.description,
            content=p.skill_md,
            license=p.license,
            compatibility=p.compatibility,
            files=sorted(p.files),
        )
