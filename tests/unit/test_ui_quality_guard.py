"""Tests for Systomic UI Quality Guard sidecar, settings store, middleware, and endpoints."""

from __future__ import annotations

import asyncio
from pathlib import Path
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient
from langchain_core.messages import HumanMessage, ToolMessage

from backend.app.domains.agent import run_context as rc
from backend.app.domains.agent.middleware.ui_quality import UiQualityMiddleware, UiQualityTracker
from backend.app.domains.agent.sandbox.file_read_state import FileReadTracker
from backend.app.domains.agent.sandbox.shell_guard import ShellGuard
from backend.app.domains.agent.sandbox.ui_quality import (
    SystomicRunner,
    UiQualitySettingsStore,
    UiQualityUpdateRequest,
)
from backend.app.main import create_app
from backend.app.shared.config import AppConfig

_REPO_UI_LINT = Path(__file__).resolve().parents[2] / "tools" / "ui-lint"


def _make_request(name: str, file_path: str) -> object:
    class _Req:
        def __init__(self) -> None:
            self.tool_call = {"id": "tc-1", "name": name, "args": {"file_path": file_path}}

    return _Req()


def test_ui_quality_settings_store_defaults_and_isolation(tmp_path: Path) -> None:
    store = UiQualitySettingsStore(project_settings_root=tmp_path / "projects")
    default_cfg = store.get_settings("proj-a")
    assert default_cfg.mode == "off"
    assert default_cfg.auto_fix is True
    assert default_cfg.max_fix_rounds == 2

    saved = store.update_settings(
        UiQualityUpdateRequest(project_id="proj-a", mode="balanced", auto_fix=False)
    )
    assert saved.mode == "balanced"
    assert saved.auto_fix is False
    assert store.get_settings("proj-a").mode == "balanced"
    assert store.get_settings("proj-b").mode == "off"


def test_systomic_sidecar_detects_and_autofixes_real_ui_defects(tmp_path: Path) -> None:
    runner = SystomicRunner(ui_lint_dir=_REPO_UI_LINT)
    status = runner.check_status()
    assert status.available is True
    assert status.oxlint_available is True
    assert status.stylelint_available is True
    assert status.systomic_version is not None

    src = tmp_path / "src"
    src.mkdir(parents=True, exist_ok=True)
    tsx = src / "BadCard.tsx"
    tsx.write_text(
        'export function BadCard() {\n'
        '  return (\n'
        '    <div className="rounded-3xl p-2 bg-[#123456]">\n'
        '      <div className="rounded-3xl bg-white p-4">\n'
        '        <button className="focus:outline-none p-1">Save</button>\n'
        '      </div>\n'
        '    </div>\n'
        '  );\n'
        '}\n',
        encoding="utf-8",
    )
    css = src / "bad.css"
    css.write_text(".btn:focus { outline: 2px solid red; }\n", encoding="utf-8")

    # Plain Python / utility ts must not match UI target filter
    py_file = src / "helper.py"
    py_file.write_text("x = 1\n", encoding="utf-8")
    util_ts = src / "math.ts"
    util_ts.write_text("export const add = (a: number, b: number) => a + b;\n", encoding="utf-8")
    assert runner.is_ui_target(tsx) is True
    assert runner.is_ui_target(css) is True
    assert runner.is_ui_target(py_file) is False
    assert runner.is_ui_target(util_ts) is False

    res = asyncio.run(
        runner.lint_files(
            [tsx, css, py_file, util_ts], workspace_root=tmp_path, mode="balanced", auto_fix=True
        )
    )
    assert "src/BadCard.tsx" in res.checked_files
    assert "src/bad.css" in res.checked_files
    assert "src/BadCard.tsx" in res.auto_fixed_files
    assert "src/bad.css" in res.auto_fixed_files
    assert "focus-visible:outline-none" in tsx.read_text(encoding="utf-8")
    assert ":focus-visible" in css.read_text(encoding="utf-8")
    rules = {d.rule for d in res.diagnostics}
    assert "systomic/concentric-radius" in rules
    assert "systomic/no-hardcoded-values" in rules

    # Without --fix, focus-visible CSS and TSX violations appear as diagnostics
    css2 = src / "check_only.css"
    css2.write_text(
        ".link:focus { outline: none; }\ninput { font-size: 12px; }\n",
        encoding="utf-8",
    )
    res_check = asyncio.run(
        runner.lint_files([css2], workspace_root=tmp_path, mode="balanced", auto_fix=False)
    )
    css_rules = {d.rule for d in res_check.diagnostics}
    assert "systomic/focus-visible" in css_rules
    assert "systomic/input-font-size" in css_rules

    # Missing sidecar degrades gracefully without crashing
    missing_runner = SystomicRunner(ui_lint_dir=tmp_path / "missing")
    assert missing_runner.check_status().available is False
    noop = asyncio.run(
        missing_runner.lint_files([tsx], workspace_root=tmp_path, mode="balanced", auto_fix=True)
    )
    assert noop.unavailable_reason is not None
    assert noop.error_count == 0


def test_ui_quality_middleware_syncs_read_tracker_and_caps_after_agent_rounds(
    tmp_path: Path,
) -> None:
    runner = SystomicRunner(ui_lint_dir=_REPO_UI_LINT)
    mw = UiQualityMiddleware()
    ws = tmp_path / "repo"
    ws.mkdir()
    comp = ws / "Widget.tsx"
    comp.write_text(
        'export function Widget() {\n'
        '  return (\n'
        '    <div className="rounded-3xl p-2">\n'
        '      <button className="rounded-3xl focus:outline-none">Go</button>\n'
        '    </div>\n'
        '  );\n'
        '}\n',
        encoding="utf-8",
    )

    read_tracker = FileReadTracker()
    read_tracker.record(comp)
    ui_tracker = UiQualityTracker(mode="balanced", auto_fix=True, max_fix_rounds=2)
    cat = rc.RunCatalog(
        session_id="sess-ui",
        workspace_path=ws,
        mode="auto",
        artifacts_dir=tmp_path / "art",
        shell_guard=ShellGuard(),
        read_tracker=read_tracker,
        ui_quality_tracker=ui_tracker,
        ui_quality_runner=runner,
    )

    async def _run() -> None:
        async with rc.RunContext.activate(cat):
            tool_msg = ToolMessage(
                content="Edited Widget.tsx", name="edit_file", tool_call_id="tc-1"
            )
            out = await mw.awrap_tool_call(
                _make_request("edit_file", "/Widget.tsx"),  # type: ignore[arg-type]
                AsyncMock(return_value=tool_msg),
            )
            assert isinstance(out, ToolMessage)
            assert "[UI Quality Guard · systomic:balanced]" in str(out.content)
            assert "systomic/concentric-radius" in str(out.content)
            # FileReadTracker MUST remain valid right after --fix without stale-write false positive
            assert read_tracker.check_writable(comp) is None

            r1 = await mw.aafter_agent({"messages": []}, None)  # type: ignore[arg-type]
            assert r1 is not None and r1["jump_to"] == "model"
            assert isinstance(r1["messages"][0], HumanMessage)
            assert "Auto-Fix Round 1/2" in str(r1["messages"][0].content)

            r2 = await mw.aafter_agent({"messages": []}, None)  # type: ignore[arg-type]
            assert r2 is not None and r2["jump_to"] == "model"
            assert "Auto-Fix Round 2/2" in str(r2["messages"][0].content)

            # Bound reached -> MUST return None to prevent infinite loops
            r3 = await mw.aafter_agent({"messages": []}, None)  # type: ignore[arg-type]
            assert r3 is None

    asyncio.run(_run())


def test_ui_quality_endpoints_and_shell_guard_verification_rules(tmp_path: Path) -> None:
    sg = ShellGuard()
    assert sg.is_verification_command("oxlint src/") is True
    assert sg.is_verification_command("stylelint src/*.css") is True
    assert sg.evaluate("oxlint src/", mode="auto").action.value == "allow"
    assert sg._eval_ast("oxlint src/", depth=0).action.value == "allow"

    ws = tmp_path / "ws"
    ws.mkdir()
    (ws / ".oxlintrc.json").write_text('{"jsPlugins": ["systomic"]}', encoding="utf-8")
    cfg = AppConfig.for_data_dir(
        tmp_path / ".data",
        default_workspace_path=ws,
        ui_lint_dir=_REPO_UI_LINT,
    )
    with TestClient(create_app(config=cfg)) as client:
        st0 = client.get(
            "/api/agent/ui-quality/state",
            params={"project_id": "p1", "workspace_path": str(ws)},
        )
        assert st0.status_code == 200
        body0 = st0.json()
        assert body0["mode"] == "off"
        assert body0["sidecar_available"] is True
        assert body0["target_has_custom_config"] is True

        upd = client.patch(
            "/api/agent/ui-quality/state",
            json={"project_id": "p1", "mode": "strict", "auto_fix": False},
        )
        assert upd.status_code == 200
        assert upd.json()["mode"] == "strict"
        assert upd.json()["auto_fix"] is False

        bad = client.patch(
            "/api/agent/ui-quality/state",
            json={"project_id": "p1", "mode": "ultra"},
        )
        assert bad.status_code == 422
