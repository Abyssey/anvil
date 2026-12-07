"""Offline unit & API tests for GitHub URL-only skill inspection and installation."""

from __future__ import annotations

import io
import json
import tarfile
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from backend.app.domains.skills.archive_extractor import parse_skill_source
from backend.app.domains.skills.registry_client import SkillsShClient
from backend.app.domains.skills.router import router as skills_router
from backend.app.domains.skills.store import PROVENANCE_FILENAME, SkillStore
from backend.app.shared.dependencies import get_skill_store
from backend.app.shared.errors import DomainError
from backend.app.shared.http import register_exception_handlers


def _tar_gz(files: dict[str, bytes], prefix: str = "repo-main") -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for rel, data in files.items():
            info = tarfile.TarInfo(name=f"{prefix}/{rel}")
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))
    return buf.getvalue()


def _skill_md(name: str, desc: str = "Helpful skill.") -> bytes:
    return f"---\nname: {name}\ndescription: {desc}\n---\n\n# {name}\nBody.\n".encode()


def test_parse_skill_source_supports_github_repo_tree_blob_and_raw_urls() -> None:
    p1 = parse_skill_source("https://github.com/acme/agent-skills.git")
    assert p1.source == "acme/agent-skills"
    assert p1.ref is None and p1.subpath is None and p1.is_github_url is True

    p2 = parse_skill_source("https://github.com/acme/agent-skills/tree/v2.0/skills/react-ui")
    assert p2.source == "acme/agent-skills"
    assert p2.ref == "v2.0"
    assert p2.subpath == "skills/react-ui"

    p3 = parse_skill_source("https://github.com/acme/agent-skills/blob/dev/skills/tdd/SKILL.md")
    assert p3.source == "acme/agent-skills"
    assert p3.ref == "dev"
    assert p3.subpath == "skills/tdd"
    assert p3.skill_id == "tdd"

    p4 = parse_skill_source(
        "https://raw.githubusercontent.com/acme/agent-skills/main/skills/lint/SKILL.md"
    )
    assert p4.source == "acme/agent-skills"
    assert p4.ref == "main"
    assert p4.subpath == "skills/lint"
    assert p4.raw_url == "https://raw.githubusercontent.com/acme/agent-skills/main/skills/lint/SKILL.md"

    p5 = parse_skill_source(
        "https://raw.githubusercontent.com/acme/solo/refs/heads/release/SKILL.md"
    )
    assert p5.source == "acme/solo"
    assert p5.ref == "release"
    assert p5.subpath == ""

    with pytest.raises(DomainError):
        parse_skill_source("https://raw.githubusercontent.com/acme/repo/main/README.md")
    with pytest.raises(DomainError):
        parse_skill_source("http://raw.githubusercontent.com/acme/repo/main/SKILL.md")
    with pytest.raises(DomainError):
        parse_skill_source("https://github.com/acme/repo/tree/main/../etc/passwd")


@pytest.mark.anyio
async def test_github_url_inspect_and_batch_install_works_without_skills_sh(
    tmp_path: Path,
) -> None:
    multi_tar = _tar_gz(
        {
            "skills/alpha-skill/SKILL.md": _skill_md("alpha-skill", "Alpha instructions"),
            "skills/alpha-skill/scripts/run.py": b"print('alpha')\n",
            "skills/beta-skill/SKILL.md": _skill_md("beta-skill", "Beta instructions"),
            "README.md": b"# Monorepo\n",
        }
    )
    branch_tar = _tar_gz(
        {
            "skills/gamma-skill/SKILL.md": _skill_md("gamma-skill", "Branch skill"),
        },
        prefix="repo-feat-v2",
    )
    raw_md = _skill_md("raw-solo", "Direct raw SKILL.md")
    seen_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        seen_urls.append(url)
        if "skills.sh" in url:
            return httpx.Response(503, text="skills.sh unreachable")
        if url.endswith("/acme/monorepo/tar.gz/HEAD"):
            return httpx.Response(200, content=multi_tar)
        if url.endswith("/acme/monorepo/tar.gz/feat/v2"):
            return httpx.Response(200, content=branch_tar)
        if url.endswith("/acme/solo/main/SKILL.md"):
            return httpx.Response(200, content=raw_md)
        return httpx.Response(404, text="not found")

    client = SkillsShClient(transport=httpx.MockTransport(handler))
    store = SkillStore(
        bundled_dir=tmp_path / "bundled",
        global_dir=tmp_path / "global",
        registry_client=client,
    )
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(skills_router)
    app.dependency_overrides[get_skill_store] = lambda: store

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http:
        # 1. Inspect multi-skill repo URL directly (no skills.sh involved)
        insp = await http.post(
            "/api/skills/github/inspect",
            json={"url": "https://github.com/acme/monorepo"},
        )
        assert insp.status_code == 200
        body = insp.json()
        assert body["source"] == "acme/monorepo"
        assert [s["name"] for s in body["skills"]] == ["alpha-skill", "beta-skill"]
        assert body["skills"][0]["file_count"] == 2
        assert "# alpha-skill" in body["skills"][0]["content"]

        # 2. Batch install both skills with GitHub provenance URLs
        inst = await http.post(
            "/api/skills/github/install",
            json={
                "url": "https://github.com/acme/monorepo",
                "skill_ids": ["alpha-skill", "beta-skill"],
                "scope": "global",
            },
        )
        assert inst.status_code == 201
        names = [s["name"] for s in inst.json()["installed"]]
        assert names == ["alpha-skill", "beta-skill"]
        meta_path = tmp_path / "global/alpha-skill" / PROVENANCE_FILENAME
        meta = json.loads(meta_path.read_text("utf-8"))
        assert meta["url"] == "https://github.com/acme/monorepo/tree/HEAD/skills/alpha-skill"
        assert (tmp_path / "global/alpha-skill/scripts/run.py").is_file()

        # 3. Branch containing '/' (/tree/feat/v2/skills/gamma-skill) auto-resolves ref
        br_insp = await http.post(
            "/api/skills/github/inspect",
            json={"url": "https://github.com/acme/monorepo/tree/feat/v2/skills/gamma-skill"},
        )
        assert br_insp.status_code == 200
        assert br_insp.json()["ref"] == "feat/v2"
        assert [s["name"] for s in br_insp.json()["skills"]] == ["gamma-skill"]

        br_inst = await http.post(
            "/api/skills/github/install",
            json={
                "url": "https://github.com/acme/monorepo/tree/feat/v2/skills/gamma-skill",
                "scope": "global",
            },
        )
        assert br_inst.status_code == 201
        assert br_inst.json()["installed"][0]["name"] == "gamma-skill"

        # 4. Direct raw.githubusercontent.com SKILL.md install (zero tarball)
        raw_url = "https://raw.githubusercontent.com/acme/solo/main/SKILL.md"
        raw_insp = await http.post("/api/skills/github/inspect", json={"url": raw_url})
        assert raw_insp.status_code == 200
        assert raw_insp.json()["skills"][0]["name"] == "raw-solo"

        raw_inst = await http.post(
            "/api/skills/github/install", json={"url": raw_url, "scope": "global"}
        )
        assert raw_inst.status_code == 201
        assert raw_inst.json()["installed"][0]["origin_url"] == raw_url

    assert not any("skills.sh" in u for u in seen_urls)
