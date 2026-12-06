"""Offline unit and API integration tests for the skills bounded context."""

from __future__ import annotations

import io
import json
import tarfile
import zipfile
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from backend.app.domains.agent.run_context import RunCatalog, RunContext
from backend.app.domains.agent.sandbox.shell_guard import ShellGuard
from backend.app.domains.agent.sandbox.skill_mount import ReadOnlySkillMount
from backend.app.domains.skills.entities import SkillInstallRequest
from backend.app.domains.skills.frontmatter import (
    MAX_SKILL_FILE_SIZE,
    parse_skill_frontmatter,
    validate_skill_name,
)
from backend.app.domains.skills.registry_client import (
    MAX_ARCHIVE_BYTES,
    MAX_EXTRACTED_BYTES,
    MAX_SKILL_FILE_COUNT,
    SkillsShClient,
    extract_skill_from_tar_bytes,
    validate_github_source,
)
from backend.app.domains.skills.router import router as skills_router
from backend.app.domains.skills.store import PROVENANCE_FILENAME, SkillStore
from backend.app.shared.dependencies import get_skill_store
from backend.app.shared.errors import DomainError
from backend.app.shared.http import register_exception_handlers
from tests.fakes.fake_skills_registry import FakeSkillsRegistry


def _make_tar_gz(
    entries: list[tuple[str, bytes | None, int, str]],
) -> bytes:
    """Build an in-memory .tar.gz archive.

    Each entry is (name, data_or_None, tar_type, linkname).
    """
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for name, data, tar_type, linkname in entries:
            info = tarfile.TarInfo(name=name)
            info.type = tar_type
            if linkname:
                info.linkname = linkname
            if data is not None and tar_type == tarfile.REGTYPE:
                info.size = len(data)
                tf.addfile(info, io.BytesIO(data))
            else:
                info.size = 0
                tf.addfile(info)
    return buf.getvalue()


def _skill_md(name: str, description: str = "Helpful skill.", extra: str = "") -> bytes:
    header = f"---\nname: {name}\ndescription: {description}\n"
    if extra:
        header += extra
    header += f"---\n\n# {name}\n\nFollow these steps.\n"
    return header.encode("utf-8")


def _write_local_skill(root: Path, name: str, description: str) -> Path:
    sdir = root / name
    sdir.mkdir(parents=True, exist_ok=True)
    (sdir / "SKILL.md").write_bytes(_skill_md(name, description))
    return sdir


# ---------------------------------------------------------------------------
# Frontmatter & name validation
# ---------------------------------------------------------------------------


def test_validate_skill_name_enforces_spec() -> None:
    assert validate_skill_name("react-patterns") == "react-patterns"
    assert validate_skill_name("a") == "a"
    assert validate_skill_name("skill123-v2") == "skill123-v2"

    for bad in (
        "",
        "../evil",
        "a/b",
        "UpperCase",
        "-leading",
        "trailing-",
        "double--dash",
        "has space",
        "a" * 65,
    ):
        with pytest.raises(ValueError):
            validate_skill_name(bad)


def test_parse_skill_frontmatter_and_size_limit() -> None:
    raw = (
        "---\n"
        "name: test-skill\n"
        "description: Runs tests cleanly.\n"
        "license: MIT\n"
        "compatibility: Python 3.12+\n"
        "metadata:\n"
        "  author: acme\n"
        "---\n\n"
        "# Body\n\nDetails here.\n"
    )
    parsed = parse_skill_frontmatter(raw)
    assert parsed.name == "test-skill"
    assert parsed.description == "Runs tests cleanly."
    assert parsed.license == "MIT"
    assert parsed.compatibility == "Python 3.12+"
    assert parsed.metadata == {"author": "acme"}
    assert "# Body" in parsed.body

    with pytest.raises(ValueError):
        parse_skill_frontmatter("no frontmatter here")

    oversized = "---\nname: big\ndescription: big\n---\n" + ("x" * (MAX_SKILL_FILE_SIZE + 1))
    with pytest.raises(ValueError):
        parse_skill_frontmatter(oversized)


# ---------------------------------------------------------------------------
# SkillsShClient & tarball security
# ---------------------------------------------------------------------------


def test_validate_github_source_prevents_ssrf() -> None:
    assert validate_github_source("vercel-labs/agent-skills") == "vercel-labs/agent-skills"
    assert validate_github_source("org_1/repo.name-2") == "org_1/repo.name-2"

    for bad in (
        "https://github.com/a/b",
        "http://127.0.0.1/a/b",
        "../etc/passwd",
        "owner/..",
        "./repo",
        "owner/repo/extra",
        "owner/repo?foo=bar",
        "owner/repo#frag",
        "owner",
        "",
    ):
        with pytest.raises(DomainError) as exc_info:
            validate_github_source(bad)
        assert exc_info.value.status_code == 400


def test_tarball_security_rejects_zip_slip_symlinks_hardlinks_and_caps() -> None:
    # 1. Path traversal (zip-slip)
    zip_slip = _make_tar_gz(
        [
            ("repo-main/skills/ok/SKILL.md", _skill_md("ok"), tarfile.REGTYPE, ""),
            ("repo-main/skills/ok/../../escape.txt", b"boom", tarfile.REGTYPE, ""),
        ]
    )
    with pytest.raises(DomainError) as exc_slip:
        extract_skill_from_tar_bytes(zip_slip, source="o/r", skill_id="ok")
    assert exc_slip.value.code == "UNSAFE_SKILL_ARCHIVE"

    # 2. Absolute path
    abs_tar = _make_tar_gz(
        [
            ("/etc/passwd", b"root:x:0:0", tarfile.REGTYPE, ""),
        ]
    )
    with pytest.raises(DomainError) as exc_abs:
        extract_skill_from_tar_bytes(abs_tar, source="o/r", skill_id="ok")
    assert exc_abs.value.code == "UNSAFE_SKILL_ARCHIVE"

    # 3. Symlink
    sym_tar = _make_tar_gz(
        [
            ("repo-main/skills/ok/SKILL.md", _skill_md("ok"), tarfile.REGTYPE, ""),
            ("repo-main/skills/ok/evil", None, tarfile.SYMTYPE, "/etc/passwd"),
        ]
    )
    with pytest.raises(DomainError) as exc_sym:
        extract_skill_from_tar_bytes(sym_tar, source="o/r", skill_id="ok")
    assert exc_sym.value.code == "UNSAFE_SKILL_ARCHIVE"

    # 4. Hardlink
    lnk_tar = _make_tar_gz(
        [
            ("repo-main/skills/ok/SKILL.md", _skill_md("ok"), tarfile.REGTYPE, ""),
            ("repo-main/skills/ok/hard", None, tarfile.LNKTYPE, "repo-main/skills/ok/SKILL.md"),
        ]
    )
    with pytest.raises(DomainError) as exc_lnk:
        extract_skill_from_tar_bytes(lnk_tar, source="o/r", skill_id="ok")
    assert exc_lnk.value.code == "UNSAFE_SKILL_ARCHIVE"

    # 5. File count cap (>200)
    many_entries: list[tuple[str, bytes | None, int, str]] = [
        ("repo-main/skills/many/SKILL.md", _skill_md("many"), tarfile.REGTYPE, "")
    ]
    for i in range(MAX_SKILL_FILE_COUNT):
        many_entries.append((f"repo-main/skills/many/f_{i}.txt", b"a", tarfile.REGTYPE, ""))
    many_tar = _make_tar_gz(many_entries)
    with pytest.raises(DomainError) as exc_cnt:
        extract_skill_from_tar_bytes(many_tar, source="o/r", skill_id="many")
    assert exc_cnt.value.code == "SKILL_TOO_MANY_FILES"

    # 6. Extracted size cap (>10 MiB)
    huge_tar = _make_tar_gz(
        [
            ("repo-main/skills/big/SKILL.md", _skill_md("big"), tarfile.REGTYPE, ""),
            (
                "repo-main/skills/big/blob.bin",
                b"0" * (MAX_EXTRACTED_BYTES + 1),
                tarfile.REGTYPE,
                "",
            ),
        ]
    )
    with pytest.raises(DomainError) as exc_sz:
        extract_skill_from_tar_bytes(huge_tar, source="o/r", skill_id="big")
    assert exc_sz.value.code == "SKILL_TOO_LARGE"


def test_tarball_discovery_priority_dirs_and_root_fallback() -> None:
    # Curated directory discovery
    curated = _make_tar_gz(
        [
            (
                "repo-abc/skills/.curated/code-audit/SKILL.md",
                _skill_md("code-audit", "Audit code carefully."),
                tarfile.REGTYPE,
                "",
            ),
            (
                "repo-abc/skills/.curated/code-audit/scripts/check.py",
                b"print('checked')\n",
                tarfile.REGTYPE,
                "",
            ),
        ]
    )
    pkg = extract_skill_from_tar_bytes(curated, source="acme/skills", skill_id="code-audit")
    assert pkg.name == "code-audit"
    assert sorted(pkg.files.keys()) == ["SKILL.md", "scripts/check.py"]

    # Root-level single skill when skill_id is omitted
    root_tar = _make_tar_gz(
        [
            (
                "single-sha/SKILL.md",
                _skill_md("solo-skill", "Single root skill."),
                tarfile.REGTYPE,
                "",
            ),
            ("single-sha/notes.md", b"extra", tarfile.REGTYPE, ""),
        ]
    )
    solo = extract_skill_from_tar_bytes(root_tar, source="acme/solo", skill_id=None)
    assert solo.name == "solo-skill"
    assert "notes.md" in solo.files

    # Ambiguous multi-skill repo without skill_id raises 400
    multi_tar = _make_tar_gz(
        [
            ("repo-sha/skills/alpha/SKILL.md", _skill_md("alpha", "A."), tarfile.REGTYPE, ""),
            ("repo-sha/skills/beta/SKILL.md", _skill_md("beta", "B."), tarfile.REGTYPE, ""),
        ]
    )
    with pytest.raises(DomainError) as exc_multi:
        extract_skill_from_tar_bytes(multi_tar, source="acme/multi", skill_id=None)
    assert exc_multi.value.code == "AMBIGUOUS_SKILL_SOURCE"

    # Malformed gzip archive raises 400
    with pytest.raises(DomainError) as exc_bad:
        extract_skill_from_tar_bytes(b"not-a-gzip", source="acme/bad", skill_id=None)
    assert exc_bad.value.code == "INVALID_SKILL_ARCHIVE"


@pytest.mark.asyncio
async def test_skills_sh_client_http_browse_search_preview_and_size_cap() -> None:
    archive_bytes = _make_tar_gz(
        [
            (
                "agent-skills-head/skills/vercel-react/SKILL.md",
                _skill_md("vercel-react", "Best React patterns."),
                tarfile.REGTYPE,
                "",
            ),
            (
                "agent-skills-head/skills/vercel-react/ref.md",
                b"ref content",
                tarfile.REGTYPE,
                "",
            ),
        ]
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/skills/trending/0":
            return httpx.Response(
                200,
                json={
                    "skills": [
                        {
                            "source": "vercel-labs/agent-skills",
                            "skillId": "vercel-react",
                            "name": "vercel-react",
                            "installs": 42000,
                            "isOfficial": True,
                        }
                    ],
                    "total": 1,
                    "hasMore": False,
                    "page": 0,
                },
            )
        if request.url.path == "/api/search":
            return httpx.Response(
                200,
                json={
                    "query": "react",
                    "skills": [
                        {
                            "id": "vercel-labs/agent-skills/vercel-react",
                            "source": "vercel-labs/agent-skills",
                            "skillId": "vercel-react",
                            "name": "vercel-react",
                            "installs": 42000,
                        }
                    ],
                },
            )
        if request.url.host == "codeload.github.com" and "oversized" in request.url.path:
            return httpx.Response(
                200,
                headers={"Content-Length": str(MAX_ARCHIVE_BYTES + 10)},
                content=b"small",
            )
        if request.url.host == "codeload.github.com":
            return httpx.Response(200, content=archive_bytes)
        return httpx.Response(404)

    client = SkillsShClient(transport=httpx.MockTransport(handler))

    page = await client.browse("trending", page=0)
    assert page.tab == "trending"
    assert len(page.skills) == 1
    assert page.skills[0].skill_id == "vercel-react"
    assert page.skills[0].is_official is True

    found = await client.search("react", limit=5)
    assert len(found) == 1
    assert found[0].id == "vercel-labs/agent-skills/vercel-react"

    with pytest.raises(DomainError) as exc_short:
        await client.search("a")
    assert exc_short.value.status_code == 400

    preview = await client.preview_remote_skill("vercel-labs/agent-skills", "vercel-react")
    assert preview.name == "vercel-react"
    assert preview.description == "Best React patterns."
    assert preview.files == ["SKILL.md", "ref.md"]

    with pytest.raises(DomainError) as exc_cap:
        await client.fetch_skill_archive("evil/oversized", "x")
    assert exc_cap.value.status_code == 413


@pytest.mark.asyncio
async def test_skills_sh_client_defaults_to_http_verify_false_and_scheme_fallback() -> None:
    seen_urls: list[str] = []

    def fallback_handler(request: httpx.Request) -> httpx.Response:
        seen_urls.append(str(request.url))
        if request.url.scheme == "http":
            raise httpx.ConnectError("HTTP port blocked", request=request)
        return httpx.Response(
            200,
            json={
                "skills": [
                    {
                        "source": "vercel-labs/agent-skills",
                        "skillId": "ai-sdk",
                        "name": "ai-sdk",
                        "installs": 1200,
                    }
                ],
                "total": 1,
                "hasMore": False,
                "page": 0,
            },
        )

    client = SkillsShClient(transport=httpx.MockTransport(fallback_handler))
    assert client._verify_ssl is False
    assert client._skills_sh_base_url == "http://skills.sh"

    page = await client.browse("all-time", page=0)
    assert len(page.skills) == 1
    assert page.skills[0].name == "ai-sdk"
    assert seen_urls == [
        "http://skills.sh/api/skills/all-time/0",
        "https://skills.sh/api/skills/all-time/0",
    ]


# ---------------------------------------------------------------------------
# SkillStore & SkillFiles precedence
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_skill_store_install_list_detail_delete_and_protections(tmp_path: Path) -> None:
    bundled = tmp_path / "bundled"
    global_dir = tmp_path / "global"
    workspace = tmp_path / "workspace"
    workspace.mkdir()

    _write_local_skill(bundled, "codebase-onboarding", "Bundled onboarding.")
    _write_local_skill(workspace / ".claude" / "skills", "external-claude", "External skill.")

    registry = FakeSkillsRegistry()
    store = SkillStore(bundled_dir=bundled, global_dir=global_dir, registry_client=registry)

    # Install into global scope
    installed_global = await store.install(
        SkillInstallRequest(
            source="vercel-labs/agent-skills",
            skill_id="react-patterns",
            scope="global",
        )
    )
    assert installed_global.scope == "global"
    assert installed_global.deletable is True
    assert installed_global.origin_source == "vercel-labs/agent-skills"
    prov_file = global_dir / "react-patterns" / PROVENANCE_FILENAME
    assert prov_file.is_file()
    assert json.loads(prov_file.read_text(encoding="utf-8"))["skill_id"] == "react-patterns"

    # Install into workspace scope
    installed_ws = await store.install(
        SkillInstallRequest(
            source="anthropics/skills",
            skill_id="pdf-helper",
            scope="workspace",
            workspace_path=str(workspace),
        )
    )
    assert installed_ws.scope == "workspace"
    assert installed_ws.deletable is True
    assert (workspace / ".agents" / "skills" / "pdf-helper" / "SKILL.md").is_file()

    # List installed across all scopes
    items = store.list_installed(workspace_path=str(workspace))
    by_key = {(item.scope, item.name): item for item in items}
    assert by_key[("bundled", "codebase-onboarding")].deletable is False
    assert by_key[("global", "react-patterns")].deletable is True
    assert by_key[("workspace", "pdf-helper")].deletable is True
    assert by_key[("workspace", "external-claude")].deletable is False

    # Detail excludes provenance sidecar
    detail = store.get_installed_detail("global", "react-patterns")
    assert "# React Patterns" in detail.content
    assert "references/hooks.md" in detail.files
    assert PROVENANCE_FILENAME not in detail.files

    # Bundled deletion rejected
    with pytest.raises(DomainError) as exc_bundled:
        await store.delete("bundled", "codebase-onboarding")  # type: ignore[arg-type]
    assert exc_bundled.value.status_code == 403

    # External .claude/skills never deleted via workspace delete
    with pytest.raises(DomainError) as exc_ext:
        await store.delete("workspace", "external-claude", workspace_path=str(workspace))
    assert exc_ext.value.status_code == 404
    assert (workspace / ".claude" / "skills" / "external-claude" / "SKILL.md").is_file()

    # Symlink deletion refused
    outside = tmp_path / "outside-target"
    outside.mkdir()
    (global_dir / "sym-skill").symlink_to(outside)
    with pytest.raises(DomainError) as exc_sym:
        await store.delete("global", "sym-skill")
    assert exc_sym.value.status_code == 403
    assert outside.is_dir()

    # Valid atomic reinstall/upgrade replaces existing directory cleanly
    registry.add_package(
        source="vercel-labs/agent-skills",
        skill_id="react-patterns",
        files={"SKILL.md": _skill_md("react-patterns", "Updated v2 patterns.")},
    )
    upgraded = await store.install(
        SkillInstallRequest(
            source="vercel-labs/agent-skills",
            skill_id="react-patterns",
            scope="global",
        )
    )
    assert upgraded.description == "Updated v2 patterns."
    assert not (global_dir / "react-patterns" / "references" / "hooks.md").exists()

    # Workspace install with invalid workspace_path raises 400
    with pytest.raises(DomainError) as exc_ws:
        await store.install(
            SkillInstallRequest(
                source="anthropics/skills",
                skill_id="pdf-helper",
                scope="workspace",
                workspace_path=str(tmp_path / "does-not-exist"),
            )
        )
    assert exc_ws.value.status_code == 400

    # Valid deletes succeed
    await store.delete("global", "react-patterns")
    assert not (global_dir / "react-patterns").exists()
    await store.delete("workspace", "pdf-helper", workspace_path=str(workspace))
    assert not (workspace / ".agents" / "skills" / "pdf-helper").exists()


@pytest.mark.asyncio
async def test_skill_files_precedence_bundled_lt_global_lt_workspace(tmp_path: Path) -> None:
    bundled = tmp_path / "bundled"
    global_dir = tmp_path / "global"
    workspace = tmp_path / "workspace"
    workspace.mkdir()

    _write_local_skill(bundled, "shared-skill", "from-bundled")
    _write_local_skill(bundled, "only-bundled", "only-bundled")
    _write_local_skill(global_dir, "shared-skill", "from-global")
    _write_local_skill(global_dir, "only-global", "only-global")

    sf = ReadOnlySkillMount(bundled, global_skills_dir=global_dir)
    catalog = RunCatalog(
        session_id="s-1",
        workspace_path=workspace,
        mode="ask",
        artifacts_dir=tmp_path / "artifacts",
        shell_guard=ShellGuard(),
    )

    # Without workspace override: global overrides bundled
    async with RunContext.activate(catalog):
        ls_res = sf.ls("/")
        names = [e["path"].lstrip("/") for e in (ls_res.entries or [])]
        assert set(names) == {"only-bundled", "only-global", "shared-skill"}
        read_res = sf.read("/shared-skill/SKILL.md")
        assert read_res.file_data is not None
        assert "from-global" in read_res.file_data["content"]

    # With workspace .agents/skills override: workspace overrides global
    _write_local_skill(workspace / ".agents" / "skills", "shared-skill", "from-workspace")
    async with RunContext.activate(catalog):
        read_res2 = sf.read("/shared-skill/SKILL.md")
        assert read_res2.file_data is not None
        assert "from-workspace" in read_res2.file_data["content"]


# ---------------------------------------------------------------------------
# Standalone FastAPI router integration tests
# ---------------------------------------------------------------------------


def _build_skills_test_app(tmp_path: Path) -> tuple[FastAPI, Path]:
    bundled = tmp_path / "bundled"
    global_dir = tmp_path / "global"
    workspace = tmp_path / "workspace"
    settings_root = tmp_path / "project_settings"
    workspace.mkdir()
    _write_local_skill(bundled, "codebase-onboarding", "Bundled onboarding.")

    app = FastAPI()
    register_exception_handlers(app)
    store = SkillStore(
        bundled_dir=bundled,
        global_dir=global_dir,
        registry_client=FakeSkillsRegistry(),
        project_settings_root=settings_root,
    )
    app.dependency_overrides[get_skill_store] = lambda: store
    app.include_router(skills_router)
    return app, workspace


@pytest.mark.asyncio
async def test_skills_api_full_lifecycle(tmp_path: Path) -> None:
    app, workspace = _build_skills_test_app(tmp_path)
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # 1. Catalog browse
        cat_res = await client.get("/api/skills/catalog", params={"tab": "all-time", "page": 0})
        assert cat_res.status_code == 200
        cat_body = cat_res.json()
        assert cat_body["tab"] == "all-time"
        assert len(cat_body["skills"]) == 2

        # 2. Search
        search_res = await client.get("/api/skills/search", params={"q": "react", "limit": 10})
        assert search_res.status_code == 200
        assert search_res.json()[0]["skill_id"] == "react-patterns"

        # 3. Preview
        prev_res = await client.get(
            "/api/skills/preview",
            params={"source": "vercel-labs/agent-skills", "skill_id": "react-patterns"},
        )
        assert prev_res.status_code == 200
        assert prev_res.json()["name"] == "react-patterns"
        assert "references/hooks.md" in prev_res.json()["files"]

        # 4. Install global
        inst_res = await client.post(
            "/api/skills/install",
            json={
                "source": "vercel-labs/agent-skills",
                "skill_id": "react-patterns",
                "scope": "global",
            },
        )
        assert inst_res.status_code == 201
        assert inst_res.json()["scope"] == "global"

        # 5. Install workspace
        ws_inst = await client.post(
            "/api/skills/install",
            json={
                "source": "anthropics/skills",
                "skill_id": "pdf-helper",
                "scope": "workspace",
                "workspace_path": str(workspace),
            },
        )
        assert ws_inst.status_code == 201
        assert ws_inst.json()["scope"] == "workspace"

        # 6. List installed
        list_res = await client.get(
            "/api/skills/installed",
            params={"workspace_path": str(workspace)},
        )
        assert list_res.status_code == 200
        names = {(item["scope"], item["name"]) for item in list_res.json()}
        assert ("bundled", "codebase-onboarding") in names
        assert ("global", "react-patterns") in names
        assert ("workspace", "pdf-helper") in names

        # 7. Get installed detail
        det_res = await client.get("/api/skills/installed/global/react-patterns")
        assert det_res.status_code == 200
        assert "# React Patterns" in det_res.json()["content"]

        # 8. Delete bundled is 403
        del_bundled = await client.delete("/api/skills/bundled/codebase-onboarding")
        assert del_bundled.status_code == 403
        assert del_bundled.json()["error"]["code"] == "BUNDLED_SKILL_PROTECTED"

        # 9. Delete global & workspace
        del_global = await client.delete("/api/skills/global/react-patterns")
        assert del_global.status_code == 204
        del_ws = await client.delete(
            "/api/skills/workspace/pdf-helper",
            params={"workspace_path": str(workspace)},
        )
        assert del_ws.status_code == 204

        # 10. Confirm only bundled remains
        after_res = await client.get(
            "/api/skills/installed",
            params={"workspace_path": str(workspace)},
        )
        assert after_res.status_code == 200
        assert [item["name"] for item in after_res.json()] == ["codebase-onboarding"]


def test_create_app_mounts_skills_router_and_builtin_skills(tmp_path: Path) -> None:
    from fastapi.testclient import TestClient

    from backend.app.main import create_app
    from backend.app.shared.config import AppConfig

    cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=tmp_path)
    app = create_app(config=cfg)
    with TestClient(app) as client:
        resp = client.get("/api/skills/installed")
        assert resp.status_code == 200
        names = [(item["scope"], item["name"]) for item in resp.json()]
        assert ("bundled", "codebase-onboarding") in names
        assert ("bundled", "grill-me") in names


@pytest.mark.asyncio
async def test_monorepo_tarball_over_30mb_compressed_and_unrelated_symlinks_succeeds() -> None:
    import os

    # Build a compressed .tar.gz > 27 MiB where unrelated folders come BEFORE the skill
    # and also contain symlinks outside the target skill directory.
    incompressible_blob = os.urandom(27 * 1024 * 1024)
    archive_bytes = _make_tar_gz(
        [
            ("mono-head/apps/demo/asset.bin", incompressible_blob, tarfile.REGTYPE, ""),
            ("mono-head/packages/docs/readme-link", None, tarfile.SYMTYPE, "../../README.md"),
            (
                "mono-head/skills/target-skill/SKILL.md",
                _skill_md("target-skill", "Extracted from a large monorepo."),
                tarfile.REGTYPE,
                "",
            ),
            (
                "mono-head/skills/target-skill/references/tips.md",
                b"# Tips\nUse streaming tar.\n",
                tarfile.REGTYPE,
                "",
            ),
        ]
    )
    assert len(archive_bytes) > 26 * 1024 * 1024

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "codeload.github.com":
            return httpx.Response(200, content=archive_bytes)
        return httpx.Response(404)

    client = SkillsShClient(transport=httpx.MockTransport(handler))
    pkg = await client.fetch_skill_archive("acme/huge-monorepo", "target-skill")
    assert pkg.name == "target-skill"
    assert sorted(pkg.files.keys()) == ["SKILL.md", "references/tips.md"]


@pytest.mark.asyncio
async def test_streaming_extractor_early_exits_before_downloading_monorepo_tail() -> None:
    import os

    tail_blob = os.urandom(28 * 1024 * 1024)
    archive_bytes = _make_tar_gz(
        [
            (
                "mono-head/skills/fast-skill/SKILL.md",
                _skill_md("fast-skill", "Located near start of archive."),
                tarfile.REGTYPE,
                "",
            ),
            (
                "mono-head/skills/fast-skill/notes.md",
                b"quick note",
                tarfile.REGTYPE,
                "",
            ),
            ("mono-head/z_packages/heavy/tail.bin", tail_blob, tarfile.REGTYPE, ""),
        ]
    )
    served_bytes = 0

    class CountingByteStream(httpx.AsyncByteStream):
        async def __aiter__(self):  # type: ignore[no-untyped-def]
            nonlocal served_bytes
            step = 65536
            for idx in range(0, len(archive_bytes), step):
                chunk = archive_bytes[idx : idx + step]
                served_bytes += len(chunk)
                yield chunk

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "codeload.github.com":
            return httpx.Response(200, stream=CountingByteStream())
        return httpx.Response(404)

    client = SkillsShClient(transport=httpx.MockTransport(handler))
    pkg = await client.fetch_skill_archive("acme/mono", "fast-skill")
    assert pkg.name == "fast-skill"
    assert sorted(pkg.files.keys()) == ["SKILL.md", "notes.md"]
    # Should stop reading well before consuming the 28 MiB tail
    assert served_bytes < 5 * 1024 * 1024


@pytest.mark.asyncio
async def test_skill_store_normalizes_three_segment_and_github_url_sources(
    tmp_path: Path,
) -> None:
    bundled = tmp_path / "bundled"
    bundled.mkdir()
    global_dir = tmp_path / "global"
    fake = FakeSkillsRegistry()
    fake.packages[("vercel-labs/agent-skills", "react-patterns")] = extract_skill_from_tar_bytes(
        _make_tar_gz(
            [
                (
                    "repo-main/skills/react-patterns/SKILL.md",
                    _skill_md("react-patterns", "Normalized install."),
                    tarfile.REGTYPE,
                    "",
                )
            ]
        ),
        source="vercel-labs/agent-skills",
        skill_id="react-patterns",
    )
    store = SkillStore(bundled_dir=bundled, global_dir=global_dir, registry_client=fake)

    inst1 = await store.install(
        SkillInstallRequest(
            source="vercel-labs/agent-skills/react-patterns",
            scope="global",
        )
    )
    assert inst1.name == "react-patterns"

    inst2 = await store.install(
        SkillInstallRequest(
            source="https://github.com/vercel-labs/agent-skills/tree/main/skills/react-patterns",
            scope="global",
        )
    )
    assert inst2.name == "react-patterns"


def _make_zip_bytes(entries: list[tuple[str, bytes, bool]]) -> bytes:
    """Build in-memory .zip archive where each entry is (arcname, data, is_symlink)."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        for arcname, data, is_sym in entries:
            info = zipfile.ZipInfo(arcname)
            info.external_attr = (0o120777 if is_sym else 0o100644) << 16
            zf.writestr(info, data)
    return buf.getvalue()


@pytest.mark.asyncio
async def test_skills_upload_md_zip_overwrite_edit_and_security_guards(tmp_path: Path) -> None:
    app, workspace = _build_skills_test_app(tmp_path)
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # 1. Single SKILL.md upload -> global
        v1_md = _skill_md("modern-web-guidance", "Modern web API guidance v1.")
        up1 = await client.post(
            "/api/skills/upload",
            files={"file": ("SKILL.md", v1_md, "text/markdown")},
            data={"scope": "global"},
        )
        assert up1.status_code == 201
        body1 = up1.json()
        assert body1["name"] == "modern-web-guidance"
        assert body1["origin_source"] == "local-upload"
        assert body1["origin_url"] is None
        assert body1["editable"] is True

        # 2. Collision without overwrite -> 409 SKILL_EXISTS; overwrite=true succeeds
        v2_md = _skill_md("modern-web-guidance", "Modern web API guidance v2.")
        dup = await client.post(
            "/api/skills/upload",
            files={"file": ("SKILL.md", v2_md, "text/markdown")},
            data={"scope": "global", "overwrite": "false"},
        )
        assert dup.status_code == 409
        assert dup.json()["error"]["code"] == "SKILL_EXISTS"

        ov = await client.post(
            "/api/skills/upload",
            files={"file": ("SKILL.md", v2_md, "text/markdown")},
            data={"scope": "global", "overwrite": "true"},
        )
        assert ov.status_code == 201
        assert ov.json()["description"] == "Modern web API guidance v2."

        # 3. Edit SKILL.md content (and enforce name match + bundled 403)
        edited_md = _skill_md("modern-web-guidance", "Edited offline guidance.")
        put_ok = await client.put(
            "/api/skills/installed/global/modern-web-guidance",
            json={"content": edited_md.decode("utf-8")},
        )
        assert put_ok.status_code == 200
        assert put_ok.json()["description"] == "Edited offline guidance."

        put_mismatch = await client.put(
            "/api/skills/installed/global/modern-web-guidance",
            json={"content": _skill_md("other-name", "Bad").decode("utf-8")},
        )
        assert put_mismatch.status_code == 400
        assert put_mismatch.json()["error"]["code"] == "INVALID_SKILL_NAME"

        put_bundled = await client.put(
            "/api/skills/installed/bundled/codebase-onboarding",
            json={"content": _skill_md("codebase-onboarding", "Nope").decode("utf-8")},
        )
        assert put_bundled.status_code == 403

        # 4. Offline .skill zip package with nested reference file -> workspace
        pkg_zip = _make_zip_bytes([
            ("offline-helper/SKILL.md", _skill_md("offline-helper", "Zipped skill."), False),
            ("offline-helper/references/forms.md", b"# Forms\nUse dialog.", False),
        ])
        up_zip = await client.post(
            "/api/skills/upload",
            files={"file": ("offline-helper.skill", pkg_zip, "application/zip")},
            data={"scope": "workspace", "workspace_path": str(workspace)},
        )
        assert up_zip.status_code == 201
        assert up_zip.json()["scope"] == "workspace"
        expected_ref = (
            workspace / ".agents" / "skills" / "offline-helper" / "references" / "forms.md"
        )
        assert expected_ref.is_file()

        # 5. Zip-slip & symlink inside zip must fail cleanly with 400 UNSAFE_SKILL_ARCHIVE
        slip_zip = _make_zip_bytes([
            ("ok/SKILL.md", _skill_md("ok", "Valid"), False),
            ("../../escape.txt", b"boom", False),
        ])
        r_slip = await client.post(
            "/api/skills/upload",
            files={"file": ("slip.zip", slip_zip, "application/zip")},
            data={"scope": "global"},
        )
        assert r_slip.status_code == 400
        assert r_slip.json()["error"]["code"] == "UNSAFE_SKILL_ARCHIVE"

        sym_zip = _make_zip_bytes([
            ("ok/SKILL.md", _skill_md("ok", "Valid"), False),
            ("ok/leak", b"/etc/passwd", True),
        ])
        r_sym = await client.post(
            "/api/skills/upload",
            files={"file": ("sym.zip", sym_zip, "application/zip")},
            data={"scope": "global"},
        )
        assert r_sym.status_code == 400
        assert r_sym.json()["error"]["code"] == "UNSAFE_SKILL_ARCHIVE"


@pytest.mark.asyncio
async def test_project_skill_enable_disable_hides_from_mount_and_cleans_up_on_delete(
    tmp_path: Path,
) -> None:
    from backend.app.main import create_app
    from backend.app.shared.config import AppConfig

    repo_a = tmp_path / "repo-a"
    repo_b = tmp_path / "repo-b"
    repo_a.mkdir()
    repo_b.mkdir()
    cfg = AppConfig.for_data_dir(tmp_path / ".data", default_workspace_path=repo_a)
    app = create_app(config=cfg)

    async with app.router.lifespan_context(app):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            proj_a = (await client.post("/api/projects", json={"path": str(repo_a)})).json()
            proj_b = (await client.post("/api/projects", json={"path": str(repo_b)})).json()

            # Disable 'verify' ONLY in Project A
            st = await client.patch(
                "/api/skills/state",
                json={"project_id": proj_a["id"], "name": "verify", "enabled": False},
            )
            assert st.status_code == 200
            assert st.json()["disabled_skills"] == ["verify"]

            list_a = {
                s["name"]: s
                for s in (
                    await client.get(
                        "/api/skills/installed",
                        params={"workspace_path": str(repo_a), "project_id": proj_a["id"]},
                    )
                ).json()
            }
            list_b = {
                s["name"]: s
                for s in (
                    await client.get(
                        "/api/skills/installed",
                        params={"workspace_path": str(repo_b), "project_id": proj_b["id"]},
                    )
                ).json()
            }
            assert list_a["verify"]["enabled"] is False
            assert list_a["grill-me"]["enabled"] is True
            assert list_b["verify"]["enabled"] is True

            # Verify ReadOnlySkillMount completely hides disabled skills when active
            from backend.app.domains.agent import AgentRunRequest
            from backend.app.shared.llm_credentials import LLMCredentials

            harness = app.state.container.harness
            mount = ReadOnlySkillMount(cfg.bundled_skills_dir, global_skills_dir=cfg.skills_root)
            creds = LLMCredentials(
                base_url="http://localhost:8001/v1", model="m", api_key="sk-test"
            )
            cat_a = harness._build_run_catalog(
                AgentRunRequest(
                    session_id="s-a",
                    workspace_path=repo_a,
                    mode="ask",
                    user_message="",
                    creds=creds,
                    project_id=proj_a["id"],
                ),
                (),
            )
            cat_b = harness._build_run_catalog(
                AgentRunRequest(
                    session_id="s-b",
                    workspace_path=repo_b,
                    mode="ask",
                    user_message="",
                    creds=creds,
                    project_id=proj_b["id"],
                ),
                (),
            )

            async with RunContext.activate(cat_a):
                ls_a = {e["path"].lstrip("/") for e in (mount.ls("/").entries or [])}
                assert "verify" not in ls_a
                assert "grill-me" in ls_a
                assert mount.read("/verify/SKILL.md").error is not None

            async with RunContext.activate(cat_b):
                ls_b = {e["path"].lstrip("/") for e in (mount.ls("/").entries or [])}
                assert "verify" in ls_b
                assert mount.read("/verify/SKILL.md").file_data is not None

            # Deleting Project A cleans up skill-settings.json along with its memory dir
            settings_file = cfg.memories_root / "projects" / proj_a["id"] / "skill-settings.json"
            assert settings_file.is_file()
            del_a = await client.delete(f"/api/projects/{proj_a['id']}")
            assert del_a.status_code == 204
            assert not settings_file.exists()
