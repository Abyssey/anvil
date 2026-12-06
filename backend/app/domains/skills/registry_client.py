"""HTTP client for skills.sh catalog discovery and GitHub archive downloads."""

from __future__ import annotations

import os
from collections.abc import Mapping
from typing import Protocol

import httpx

from backend.app.domains.skills import entities as e
from backend.app.domains.skills.archive_extractor import (
    MAX_ARCHIVE_BYTES,
    MAX_ARCHIVE_MEMBERS,
    MAX_EXTRACTED_BYTES,
    MAX_SKILL_FILE_COUNT,
    MAX_TOTAL_BUFFERED_BYTES,
    ExtractedSkillPackage,
    extract_skill_from_tar_bytes,
    extract_skill_from_tar_stream,
    fail_skill_operation,
    normalize_skill_source_input,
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
    "SKILLS_SH_BASE_URL",
    "ExtractedSkillPackage",
    "SkillsRegistryProtocol",
    "SkillsShClient",
    "extract_skill_from_tar_bytes",
    "extract_skill_from_tar_stream",
    "normalize_skill_source_input",
    "validate_github_source",
]

SKILLS_SH_BASE_URL, CODELOAD_BASE_URL = "http://skills.sh", "https://codeload.github.com"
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


class SkillsShClient:
    """Async HTTP client for browsing skills.sh and streaming GitHub tarballs."""

    def __init__(
        self,
        *,
        skills_sh_base_url: str | None = None,
        codeload_base_url: str | None = None,
        verify_ssl: bool = False,
        timeout: float = 20.0,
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

    async def fetch_skill_archive(
        self, source: str, skill_id: str | None = None
    ) -> ExtractedSkillPackage:
        norm_src, norm_sid = normalize_skill_source_input(source, skill_id)
        src = validate_github_source(norm_src)
        owner, repo = src.split("/", 1)
        url = f"{self._codeload_base_url}/{owner}/{repo}/tar.gz/HEAD"
        try:
            async with self._client(archive=True) as client, client.stream("GET", url) as resp:
                if resp.status_code == 404:
                    raise DomainError(f"Repo '{src}' not found.", 404, "SKILL_REPO_NOT_FOUND")
                if resp.status_code != 200:
                    fail_skill_operation(
                        "HTTP", 502, "SKILL_DOWNLOAD_FAILED", "skills.archive_download_failed"
                    )
                cl = resp.headers.get("Content-Length")
                if cl and cl.isdigit() and int(cl) > MAX_ARCHIVE_BYTES:
                    raise DomainError("Archive exceeds max cap.", 413, "SKILL_ARCHIVE_TOO_LARGE")
                return await pump_archive_response(resp, src, norm_sid)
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
