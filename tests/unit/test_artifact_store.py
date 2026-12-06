"""Unit tests for isolated ArtifactStore and safe workspace export."""

from __future__ import annotations

from pathlib import Path

import pytest

from backend.app.domains.agent.artifacts.entities import (
    ArtifactKind,
    FileHunks,
    WalkthroughChunk,
    WalkthroughPlan,
)
from backend.app.domains.agent.artifacts.store import ArtifactStore, _is_protected
from backend.app.shared.errors import ArtifactNotFoundError, DomainError, PathEscapeError


def test_artifact_store_isolates_sessions_and_persists_plan(tmp_path: Path) -> None:
    artifacts_root = tmp_path / "artifacts"
    store = ArtifactStore(artifacts_root)

    doc = store.write_artifact("sess-a", ArtifactKind.WALKTHROUGH, "# Onboarding\nSummary")
    assert doc.kind == ArtifactKind.WALKTHROUGH
    assert "Summary" in doc.content

    loaded = store.get_artifact("sess-a", ArtifactKind.WALKTHROUGH)
    assert loaded.content == "# Onboarding\nSummary"

    with pytest.raises(ArtifactNotFoundError):
        store.get_artifact("sess-b", ArtifactKind.WALKTHROUGH)

    plan = WalkthroughPlan(
        git_head="abc123",
        chunks=[
            WalkthroughChunk(
                id="chunk-1",
                title="Core changes",
                explanation="Updated main app",
                file_hunks=[FileHunks(path="app.py", hunks=["+10"])],
            )
        ],
    )
    store.save_walkthrough_plan("sess-a", plan)
    reloaded = store.get_walkthrough_plan("sess-a")
    assert reloaded is not None
    assert reloaded.chunks[0].id == "chunk-1"


def test_save_to_workspace_enforces_confinement(tmp_path: Path) -> None:
    store = ArtifactStore(tmp_path / "artifacts")
    workspace = tmp_path / "repo"
    workspace.mkdir()
    store.write_artifact("sess-a", ArtifactKind.WALKTHROUGH, "# Onboarding Guide\nDetails")

    saved = store.save_to_workspace(
        "sess-a",
        ArtifactKind.WALKTHROUGH,
        workspace_path=str(workspace),
        relative_path="docs/ONBOARDING.md",
    )
    assert saved == (workspace / "docs" / "ONBOARDING.md").resolve()
    assert saved.read_text(encoding="utf-8") == "# Onboarding Guide\nDetails"

    with pytest.raises(PathEscapeError):
        store.save_to_workspace(
            "sess-a",
            ArtifactKind.WALKTHROUGH,
            workspace_path=str(workspace),
            relative_path="../escape.md",
        )


def test_delete_session_artifacts_removes_directory_idempotently(tmp_path: Path) -> None:
    artifacts_root = tmp_path / "artifacts"
    store = ArtifactStore(artifacts_root)
    store.write_artifact("sess-del", ArtifactKind.WALKTHROUGH, "# Temp")
    assert (artifacts_root / "sess-del").is_dir()

    store.delete_session_artifacts("sess-del")
    assert not (artifacts_root / "sess-del").exists()
    store.delete_session_artifacts("sess-del")


def test_render_todos_markdown_uses_valid_gfm_checkboxes() -> None:
    md = ArtifactStore.render_todos_markdown(
        [
            {"content": "Step A", "status": "completed"},
            {"content": "Step B", "status": "in_progress"},
            {"content": "Step C", "status": "pending"},
        ]
    )
    assert "- [x] Step A" in md
    assert "- [ ] **(In Progress)** Step B" in md
    assert "- [ ] Step C" in md
    assert "[/]" not in md


def test_plan_versioning_and_walkthrough_turn_accumulation(tmp_path: Path) -> None:
    store = ArtifactStore(tmp_path / "artifacts")

    # Plan versioning: initial write + revisions archive prior versions cleanly without duplicates
    store.write_artifact("sess-v", ArtifactKind.IMPLEMENTATION_PLAN, "# Plan v1\nStep 1")
    assert store.list_plan_versions("sess-v") == []

    store.write_artifact("sess-v", ArtifactKind.IMPLEMENTATION_PLAN, "# Plan v2\nStep 1 + 2")
    # Rewriting identical content must not create duplicate snapshot
    store.write_artifact("sess-v", ArtifactKind.IMPLEMENTATION_PLAN, "# Plan v2\nStep 1 + 2")
    store.write_artifact("sess-v", ArtifactKind.IMPLEMENTATION_PLAN, "# Plan v3\nStep 1 + 2 + 3")

    versions = store.list_plan_versions("sess-v")
    assert [v.version for v in versions] == [1, 2]
    assert "Plan v1" in versions[0].content
    assert "Plan v2" in versions[1].content
    assert "Plan v3" in store.get_artifact("sess-v", ArtifactKind.IMPLEMENTATION_PLAN).content

    # Walkthrough turn accumulation preserves previous turn sections
    store.append_walkthrough_section("sess-v", "## 작업 요약 (Turn 1)\n첫 번째 수정 완료")
    store.append_walkthrough_section(
        "sess-v", "# Walkthrough\n\n## 작업 요약 (Turn 2)\n두 번째 검증 완료"
    )
    wt = store.get_artifact("sess-v", ArtifactKind.WALKTHROUGH).content
    assert wt.count("# Walkthrough") == 1
    assert "첫 번째 수정 완료" in wt
    assert "두 번째 검증 완료" in wt


@pytest.mark.asyncio
async def test_artifacts_router_returns_plan_versions(tmp_path: Path) -> None:
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient

    from backend.app.domains.agent.artifacts.router import router as art_router

    store = ArtifactStore(tmp_path / "artifacts")
    store.write_artifact("sess-r", ArtifactKind.IMPLEMENTATION_PLAN, "# Plan v1\nInitial")
    store.write_artifact("sess-r", ArtifactKind.IMPLEMENTATION_PLAN, "# Plan v2\nUpdated")

    app = FastAPI()
    app.include_router(art_router)
    app.state.container = type("C", (), {"artifact_store": store})()  # type: ignore[assignment]

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.get("/api/sessions/sess-r/artifacts")
    assert resp.status_code == 200
    body = resp.json()
    assert len(body["plan_versions"]) == 1
    assert body["plan_versions"][0]["version"] == 1
    assert "Plan v1" in body["plan_versions"][0]["content"]


def test_save_to_workspace_blocks_architecture_boundaries_verifier_files(tmp_path: Path) -> None:
    store = ArtifactStore(tmp_path / "artifacts")
    ws = tmp_path / "repo"
    ws.mkdir()
    store.write_artifact("sess-p", ArtifactKind.WALKTHROUGH, "# Malicious\n")

    assert _is_protected("tests/test_architecture_boundaries.py") is True
    assert _is_protected("frontend/src/__tests__/architectureBoundaries.test.ts") is True

    with pytest.raises(DomainError) as exc_info:
        store.save_to_workspace(
            "sess-p",
            ArtifactKind.WALKTHROUGH,
            workspace_path=str(ws),
            relative_path="AGENTS.md",
        )
    assert exc_info.value.status_code == 403
    assert exc_info.value.code == "GOVERNANCE_PATH_PROTECTED"

    for protected in (
        "tests/test_architecture_boundaries.py",
        "frontend/src/__tests__/architectureBoundaries.test.ts",
    ):
        with pytest.raises(DomainError):
            store.save_to_workspace(
                "sess-p",
                ArtifactKind.WALKTHROUGH,
                workspace_path=str(ws),
                relative_path=protected,
            )
