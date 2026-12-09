"""Per-project UI Quality Guard settings store and isolated Systomic (Oxlint+Stylelint) runner."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import os
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from backend.app.shared import fs
from backend.app.shared.errors import DomainError, PathEscapeError

logger = logging.getLogger(__name__)

UiQualityMode = Literal["off", "balanced", "strict"]
UI_QUALITY_SETTINGS_FILENAME = "ui-quality-settings.json"
_UI_ALWAYS_EXTS = frozenset({".tsx", ".jsx", ".css", ".scss"})
_UI_MAYBE_EXTS = frozenset({".ts", ".js"})
_SKIP_DIR_PARTS = frozenset({
    "node_modules", ".git", "dist", "build", ".next", ".venv", "__pycache__",
})
_UI_SCRIPT_HINTS = ("@systomic", "stylex.", "cva(", "tv(", "classname=", "twmerge(", "clsx(")
_OXLINT_CUSTOM_CFG_FILES = (
    ".oxlintrc.json",
    ".oxlintrc",
    "oxlint.config.ts",
    "oxlint.config.mjs",
    "oxlint.config.js",
)
_STYLELINT_CUSTOM_CFG_FILES = (
    "stylelint.config.mjs",
    "stylelint.config.cjs",
    "stylelint.config.js",
    ".stylelintrc.json",
    ".stylelintrc",
)
_DEFAULT_SETUP_HINT = "cd tools/ui-lint && npm install"
_DEFAULT_TIMEOUT_S = 10.0


class UiQualitySettings(BaseModel):
    mode: UiQualityMode = "off"
    auto_fix: bool = True
    max_fix_rounds: int = Field(default=2, ge=1, le=5)


class UiQualitySidecarStatus(BaseModel):
    available: bool
    oxlint_available: bool
    stylelint_available: bool
    systomic_version: str | None = None
    setup_hint: str | None = None


class UiQualityStateResponse(BaseModel):
    project_id: str | None = None
    mode: UiQualityMode = "off"
    auto_fix: bool = True
    max_fix_rounds: int = 2
    sidecar_available: bool = False
    oxlint_available: bool = False
    stylelint_available: bool = False
    systomic_version: str | None = None
    target_has_custom_config: bool = False
    setup_hint: str | None = None


class UiQualityUpdateRequest(BaseModel):
    project_id: str = Field(min_length=1)
    mode: UiQualityMode
    auto_fix: bool = True


@dataclass(frozen=True)
class UiQualityDiagnostic:
    file: str
    line: int
    column: int
    rule: str
    severity: Literal["error", "warning"]
    message: str


@dataclass(frozen=True)
class UiQualityRunResult:
    checked_files: tuple[str, ...] = ()
    auto_fixed_files: tuple[str, ...] = ()
    diagnostics: tuple[UiQualityDiagnostic, ...] = ()
    error_count: int = 0
    warning_count: int = 0
    used_custom_config: bool = False
    unavailable_reason: str | None = None
    timed_out: bool = False

    def format_feedback(self, *, heading: str, max_per_file: int = 12, max_total: int = 24) -> str:
        lines: list[str] = [heading]
        if self.auto_fixed_files:
            lines.append(
                f"- Auto-fixed (`--fix`): {', '.join(self.auto_fixed_files)}"
            )
        if not self.diagnostics:
            if self.auto_fixed_files:
                lines.append("- Remaining issues: 0 errors, 0 warnings.")
            return "\n".join(lines)

        lines.append(
            f"- Remaining systomic issues: {self.error_count} error(s), "
            f"{self.warning_count} warning(s)."
        )
        per_file_counts: dict[str, int] = {}
        emitted = 0
        for diag in self.diagnostics:
            if emitted >= max_total:
                break
            count = per_file_counts.get(diag.file, 0)
            if count >= max_per_file:
                continue
            per_file_counts[diag.file] = count + 1
            emitted += 1
            loc = f"{diag.file}:{diag.line}:{diag.column}"
            lines.append(f"  - [{diag.severity}] {loc} ({diag.rule}): {diag.message}")
        if (hidden := len(self.diagnostics) - emitted) > 0:
            lines.append(f"  - ... and {hidden} more diagnostic(s).")
        return "\n".join(lines)


def _sha256_bytes(path: Path) -> str:
    with contextlib.suppress(OSError):
        if path.is_file():
            return hashlib.sha256(path.read_bytes()).hexdigest()
    return ""


def _rel_display(path: Path, workspace_root: Path) -> str:
    try:
        return str(path.resolve().relative_to(workspace_root.resolve())).replace("\\", "/")
    except ValueError:
        return path.name


def _normalize_oxlint_rule(code: object) -> str:
    raw = str(code or "systomic").strip()
    if raw.startswith("systomic(") and raw.endswith(")"):
        return f"systomic/{raw[9:-1]}"
    return raw


class UiQualitySettingsStore:
    """Persist per-project UI Quality Guard preferences under DATA_DIR/memories/projects/."""

    def __init__(self, *, project_settings_root: Path) -> None:
        self._project_settings_root = project_settings_root.resolve()

    def _settings_path(self, project_id: str) -> Path:
        clean = Path(project_id.strip()).name
        if not clean or clean != project_id.strip() or clean in {".", ".."}:
            raise DomainError("Invalid project_id.", status_code=400, code="INVALID_PROJECT_ID")
        try:
            proj_dir = fs.resolve_confined(self._project_settings_root, clean, reject_root=True)
        except PathEscapeError as exc:
            raise DomainError(str(exc), status_code=400, code="INVALID_PROJECT_ID") from exc
        return proj_dir / UI_QUALITY_SETTINGS_FILENAME

    def get_settings(self, project_id: str | None) -> UiQualitySettings:
        if not project_id or not project_id.strip():
            return UiQualitySettings()
        path = self._settings_path(project_id)
        if not path.is_file():
            return UiQualitySettings()
        with contextlib.suppress(OSError, ValueError):
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return UiQualitySettings.model_validate(data)
        return UiQualitySettings()

    def update_settings(self, req: UiQualityUpdateRequest) -> UiQualitySettings:
        path = self._settings_path(req.project_id)
        settings = UiQualitySettings(mode=req.mode, auto_fix=req.auto_fix)
        fs.atomic_write(path, settings.model_dump_json(indent=2) + "\n")
        return settings


class SystomicRunner:
    """Run isolated Oxlint + Stylelint Systomic checks on workspace UI files."""

    def __init__(
        self,
        *,
        ui_lint_dir: Path | None = None,
        timeout_s: float = _DEFAULT_TIMEOUT_S,
    ) -> None:
        self._ui_lint_dir = ui_lint_dir.resolve() if ui_lint_dir is not None else None
        self._timeout_s = max(1.0, timeout_s)

    def _bin_path(self, name: Literal["oxlint", "stylelint"]) -> Path | None:
        if self._ui_lint_dir is None:
            return None
        cand = self._ui_lint_dir / "node_modules" / ".bin" / name
        if cand.is_file() and os.access(cand, os.X_OK):
            return cand
        return None

    def _subprocess_env(self) -> dict[str, str]:
        env = dict(os.environ)
        local_bin = str((Path.home() / ".local" / "bin").resolve())
        current_path = env.get("PATH", "")
        parts = [p for p in current_path.split(os.pathsep) if p]
        if local_bin not in parts:
            env["PATH"] = f"{local_bin}{os.pathsep}{current_path}" if current_path else local_bin
        env.setdefault("NO_COLOR", "1")
        return env

    def check_status(self) -> UiQualitySidecarStatus:
        oxlint_ok = self._bin_path("oxlint") is not None
        stylelint_ok = self._bin_path("stylelint") is not None
        version: str | None = None
        if self._ui_lint_dir is not None:
            pkg = self._ui_lint_dir / "node_modules" / "systomic" / "package.json"
            if pkg.is_file():
                with contextlib.suppress(OSError, ValueError):
                    parsed = json.loads(pkg.read_text(encoding="utf-8"))
                    if isinstance(parsed, dict) and isinstance(parsed.get("version"), str):
                        version = parsed["version"]
        available = bool(oxlint_ok and version)
        return UiQualitySidecarStatus(
            available=available,
            oxlint_available=oxlint_ok,
            stylelint_available=stylelint_ok,
            systomic_version=version,
            setup_hint=None if available else _DEFAULT_SETUP_HINT,
        )

    @staticmethod
    def is_ui_target(path: Path) -> bool:
        parts_low = {part.lower() for part in path.parts}
        if parts_low & _SKIP_DIR_PARTS:
            return False
        name_low = path.name.lower()
        test_sfx = (".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx", ".d.ts")
        if any(name_low.endswith(sfx) for sfx in test_sfx):
            return False
        suffix = path.suffix.lower()
        if suffix in _UI_ALWAYS_EXTS:
            return True
        if suffix in _UI_MAYBE_EXTS and path.is_file():
            with contextlib.suppress(OSError):
                sample = path.read_text(encoding="utf-8", errors="ignore")[:8192].lower()
                return any(tok in sample for tok in _UI_SCRIPT_HINTS)
        return False

    @staticmethod
    def _find_custom_config(workspace_root: Path, candidates: tuple[str, ...]) -> Path | None:
        for fname in candidates:
            cfg = workspace_root / fname
            if cfg.is_file():
                with contextlib.suppress(OSError):
                    if "systomic" in cfg.read_text(encoding="utf-8", errors="ignore").lower():
                        return cfg
        return None

    def has_custom_config(self, workspace_root: Path) -> bool:
        return bool(
            self._find_custom_config(workspace_root, _OXLINT_CUSTOM_CFG_FILES)
            or self._find_custom_config(workspace_root, _STYLELINT_CUSTOM_CFG_FILES)
        )

    def _resolve_config(
        self, workspace_root: Path, kind: Literal["oxlint", "stylelint"], mode: UiQualityMode
    ) -> tuple[Path | None, bool]:
        if mode == "off" or self._ui_lint_dir is None:
            return None, False
        candidates = _OXLINT_CUSTOM_CFG_FILES if kind == "oxlint" else _STYLELINT_CUSTOM_CFG_FILES
        if (custom := self._find_custom_config(workspace_root, candidates)) is not None:
            return custom, True
        preset = "strict" if mode == "strict" else "balanced"
        ext = "oxlintrc.json" if kind == "oxlint" else "stylelint.mjs"
        cfg = self._ui_lint_dir / "configs" / f"{preset}.{ext}"
        return (cfg if cfg.is_file() else None), False

    async def _exec_json(
        self, cmd: list[str], *, cwd: Path
    ) -> tuple[str, str, int, bool]:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            cwd=str(cwd),
            env=self._subprocess_env(),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            out_b, err_b = await asyncio.wait_for(proc.communicate(), timeout=self._timeout_s)
        except TimeoutError:
            with contextlib.suppress(ProcessLookupError):
                proc.kill()
            await proc.wait()
            return "", "", -1, True
        return (
            out_b.decode("utf-8", errors="replace"),
            err_b.decode("utf-8", errors="replace"),
            proc.returncode or 0,
            False,
        )

    @staticmethod
    def _parse_oxlint(stdout: str, workspace_root: Path) -> list[UiQualityDiagnostic]:
        if not stdout.strip():
            return []
        try:
            payload = json.loads(stdout)
        except ValueError:
            return []
        raw_diags = payload.get("diagnostics") if isinstance(payload, dict) else None
        if not isinstance(raw_diags, list):
            return []
        diags: list[UiQualityDiagnostic] = []
        for entry in raw_diags:
            if not isinstance(entry, dict):
                continue
            code = _normalize_oxlint_rule(entry.get("code"))
            sev_raw = str(entry.get("severity") or "warning").lower()
            sev: Literal["error", "warning"] = "error" if sev_raw == "error" else "warning"
            fname = _rel_display(Path(str(entry.get("filename") or "")), workspace_root)
            line, col = 1, 1
            if isinstance(labels := entry.get("labels"), list) and labels:
                span = labels[0].get("span") if isinstance(labels[0], dict) else None
                if isinstance(span, dict):
                    line = int(span.get("line") or 1)
                    col = int(span.get("column") or 1)
            diags.append(UiQualityDiagnostic(
                file=fname, line=line, column=col, rule=code,
                severity=sev, message=str(entry.get("message") or "").strip(),
            ))
        return diags

    @staticmethod
    def _parse_stylelint(stdout: str, workspace_root: Path) -> list[UiQualityDiagnostic]:
        if not stdout.strip():
            return []
        try:
            payload = json.loads(stdout)
        except ValueError:
            return []
        if not isinstance(payload, list):
            return []
        diags: list[UiQualityDiagnostic] = []
        for item in payload:
            if not isinstance(item, dict):
                continue
            fname = _rel_display(Path(str(item.get("source") or "")), workspace_root)
            for warn in item.get("warnings") or ():
                if not isinstance(warn, dict):
                    continue
                sev_raw = str(warn.get("severity") or "warning").lower()
                sev: Literal["error", "warning"] = "error" if sev_raw == "error" else "warning"
                diags.append(UiQualityDiagnostic(
                    file=fname,
                    line=int(warn.get("line") or 1),
                    column=int(warn.get("column") or 1),
                    rule=str(warn.get("rule") or "systomic"),
                    severity=sev,
                    message=str(warn.get("text") or "").strip(),
                ))
        return diags

    async def lint_files(
        self,
        files: Sequence[Path],
        *,
        workspace_root: Path,
        mode: UiQualityMode,
        auto_fix: bool = True,
    ) -> UiQualityRunResult:
        if mode == "off":
            return UiQualityRunResult()
        status = await asyncio.to_thread(self.check_status)
        if not status.available:
            return UiQualityRunResult(
                unavailable_reason=status.setup_hint or "Sidecar unavailable."
            )

        targets = await asyncio.to_thread(
            lambda: [p.resolve() for p in files if p.is_file() and self.is_ui_target(p)]
        )
        if not targets:
            return UiQualityRunResult()

        js_files = [p for p in targets if p.suffix.lower() not in {".css", ".scss"}]
        css_files = [p for p in targets if p.suffix.lower() in {".css", ".scss"}]
        before_hashes = await asyncio.to_thread(lambda: {p: _sha256_bytes(p) for p in targets})
        diags: list[UiQualityDiagnostic] = []
        used_custom = False
        timed_out = False

        if js_files and (ox_bin := self._bin_path("oxlint")) is not None:
            cfg, is_custom = self._resolve_config(workspace_root, "oxlint", mode)
            if cfg is not None:
                used_custom = used_custom or is_custom
                cmd = [str(ox_bin), "--config", str(cfg), "--format", "json"]
                if auto_fix:
                    cmd.append("--fix")
                cmd.extend(str(p) for p in js_files)
                stdout, stderr, _, to = await self._exec_json(cmd, cwd=workspace_root)
                if to:
                    timed_out = True
                else:
                    if stderr.strip() and not stdout.strip():
                        logger.warning("ui_quality.oxlint_stderr", extra={"detail": stderr[:300]})
                    diags.extend(self._parse_oxlint(stdout, workspace_root))

        if css_files and (st_bin := self._bin_path("stylelint")) is not None:
            cfg, is_custom = self._resolve_config(workspace_root, "stylelint", mode)
            if cfg is not None:
                used_custom = used_custom or is_custom
                cmd = [str(st_bin), "--config", str(cfg), "--formatter", "json"]
                if auto_fix:
                    cmd.append("--fix")
                cmd.extend(str(p) for p in css_files)
                stdout, stderr, _, to = await self._exec_json(cmd, cwd=workspace_root)
                if to:
                    timed_out = True
                else:
                    report_raw = stdout.strip() or stderr.strip()
                    parsed_css = self._parse_stylelint(report_raw, workspace_root)
                    if report_raw and not parsed_css and not report_raw.startswith("["):
                        logger.warning(
                            "ui_quality.stylelint_stderr", extra={"detail": report_raw[:300]}
                        )
                    diags.extend(parsed_css)

        fixed = await asyncio.to_thread(
            lambda: tuple(
                _rel_display(p, workspace_root)
                for p in targets
                if auto_fix and _sha256_bytes(p) != before_hashes[p]
            )
        )
        err_count = sum(1 for d in diags if d.severity == "error")
        warn_count = sum(1 for d in diags if d.severity == "warning")
        return UiQualityRunResult(
            checked_files=tuple(_rel_display(p, workspace_root) for p in targets),
            auto_fixed_files=fixed,
            diagnostics=tuple(diags),
            error_count=err_count,
            warning_count=warn_count,
            used_custom_config=used_custom,
            timed_out=timed_out,
        )
