"""Isolated Systomic (Oxlint + Stylelint) UI quality runner with monorepo discovery."""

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

from pydantic import BaseModel

logger = logging.getLogger(__name__)

_UI_ALWAYS_EXTS = frozenset({".tsx", ".jsx", ".css", ".scss"})
_UI_MAYBE_EXTS = frozenset({".ts", ".js", ".mts", ".mjs"})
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


class UiQualitySidecarStatus(BaseModel):
    available: bool
    oxlint_available: bool
    stylelint_available: bool
    systomic_version: str | None = None
    setup_hint: str | None = None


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


def _resolve_reported_file(raw_name: object, workspace_root: Path, cwd: Path | None) -> str:
    raw = str(raw_name or "").strip()
    if not raw:
        return ""
    candidate = Path(raw)
    resolved = candidate if candidate.is_absolute() or cwd is None else (cwd / candidate)
    return _rel_display(resolved, workspace_root)


def _normalize_oxlint_rule(code: object) -> str:
    raw = str(code or "systomic").strip()
    if raw.startswith("systomic(") and raw.endswith(")"):
        return f"systomic/{raw[9:-1]}"
    return raw


def _nearest_project_root(file_path: Path, ws_root: Path) -> Path:
    cur = file_path.resolve().parent
    while cur == ws_root or cur.is_relative_to(ws_root):
        if (cur / "package.json").is_file():
            return cur
        if cur == ws_root:
            break
        cur = cur.parent
    return ws_root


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

    def _resolve_config_for_file(
        self,
        file_path: Path,
        ws_root: Path,
        kind: Literal["oxlint", "stylelint"],
    ) -> tuple[Path | None, Path, bool]:
        candidates = (
            _OXLINT_CUSTOM_CFG_FILES if kind == "oxlint" else _STYLELINT_CUSTOM_CFG_FILES
        )
        cur = file_path.resolve().parent
        while cur == ws_root or cur.is_relative_to(ws_root):
            for fname in candidates:
                cfg = cur / fname
                if cfg.is_file():
                    with contextlib.suppress(OSError):
                        if "systomic" in cfg.read_text(encoding="utf-8", errors="ignore").lower():
                            return cfg, cur, True
            if cur == ws_root:
                break
            cur = cur.parent
        if self._ui_lint_dir is None:
            return None, ws_root, False
        cfg_name = "oxlintrc.json" if kind == "oxlint" else "stylelint.mjs"
        default_cfg = self._ui_lint_dir / "configs" / cfg_name
        cwd = _nearest_project_root(file_path, ws_root)
        return (default_cfg if default_cfg.is_file() else None), cwd, False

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
        max_bytes = 4 * 1024 * 1024
        try:
            async def _read(stream: asyncio.StreamReader | None) -> bytes:
                if stream is None:
                    return b""
                buf = bytearray()
                while len(buf) < max_bytes:
                    chunk = await stream.read(min(65_536, max_bytes - len(buf)))
                    if not chunk:
                        break
                    buf.extend(chunk)
                return bytes(buf)

            async def _collect() -> tuple[bytes, bytes]:
                out_b, err_b = await asyncio.gather(_read(proc.stdout), _read(proc.stderr))
                await proc.wait()
                return out_b, err_b

            out_b, err_b = await asyncio.wait_for(_collect(), timeout=self._timeout_s)
        except TimeoutError:
            with contextlib.suppress(ProcessLookupError):
                proc.kill()
            await proc.wait()
            return "", "", -1, True
        except BaseException:
            if proc.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    proc.kill()
            with contextlib.suppress(BaseException):
                await proc.wait()
            raise
        return (
            out_b.decode("utf-8", errors="replace"),
            err_b.decode("utf-8", errors="replace"),
            proc.returncode or 0,
            False,
        )

    @staticmethod
    def _parse_oxlint(
        stdout: str, workspace_root: Path, *, cwd: Path | None = None
    ) -> list[UiQualityDiagnostic]:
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
            fname = _resolve_reported_file(entry.get("filename"), workspace_root, cwd)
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
    def _parse_stylelint(
        stdout: str, workspace_root: Path, *, cwd: Path | None = None
    ) -> list[UiQualityDiagnostic]:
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
            fname = _resolve_reported_file(item.get("source"), workspace_root, cwd)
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
        auto_fix: bool = True,
    ) -> UiQualityRunResult:
        status = await asyncio.to_thread(self.check_status)
        if not status.available:
            return UiQualityRunResult(
                unavailable_reason=status.setup_hint or "Sidecar unavailable."
            )

        ws_root = workspace_root.resolve()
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
            groups: dict[tuple[Path, Path, bool], list[Path]] = {}
            for p in js_files:
                cfg, cwd, is_custom = await asyncio.to_thread(
                    self._resolve_config_for_file, p, ws_root, "oxlint"
                )
                if cfg is not None:
                    groups.setdefault((cfg, cwd, is_custom), []).append(p)
            for (cfg, cwd, is_custom), grp in groups.items():
                used_custom = used_custom or is_custom
                cmd = [str(ox_bin), "--config", str(cfg), "--format", "json"]
                if auto_fix:
                    cmd.append("--fix")
                cmd.extend(str(p) for p in grp)
                stdout, stderr, _, to = await self._exec_json(cmd, cwd=cwd)
                if to:
                    timed_out = True
                else:
                    if stderr.strip() and not stdout.strip():
                        logger.warning("ui_quality.oxlint_stderr", extra={"detail": stderr[:300]})
                    diags.extend(self._parse_oxlint(stdout, ws_root, cwd=cwd))

        if css_files and (st_bin := self._bin_path("stylelint")) is not None:
            groups = {}
            for p in css_files:
                cfg, cwd, is_custom = await asyncio.to_thread(
                    self._resolve_config_for_file, p, ws_root, "stylelint"
                )
                if cfg is not None:
                    groups.setdefault((cfg, cwd, is_custom), []).append(p)
            for (cfg, cwd, is_custom), grp in groups.items():
                used_custom = used_custom or is_custom
                cmd = [str(st_bin), "--config", str(cfg), "--formatter", "json"]
                if auto_fix:
                    cmd.append("--fix")
                cmd.extend(str(p) for p in grp)
                stdout, stderr, _, to = await self._exec_json(cmd, cwd=cwd)
                if to:
                    timed_out = True
                else:
                    report_raw = stdout.strip() or stderr.strip()
                    parsed_css = self._parse_stylelint(report_raw, ws_root, cwd=cwd)
                    if report_raw and not parsed_css and not report_raw.startswith("["):
                        logger.warning(
                            "ui_quality.stylelint_stderr", extra={"detail": report_raw[:300]}
                        )
                    diags.extend(parsed_css)

        fixed = await asyncio.to_thread(
            lambda: tuple(
                _rel_display(p, ws_root)
                for p in targets
                if auto_fix and _sha256_bytes(p) != before_hashes[p]
            )
        )
        err_count = sum(1 for d in diags if d.severity == "error")
        warn_count = sum(1 for d in diags if d.severity == "warning")
        return UiQualityRunResult(
            checked_files=tuple(_rel_display(p, ws_root) for p in targets),
            auto_fixed_files=fixed,
            diagnostics=tuple(diags),
            error_count=err_count,
            warning_count=warn_count,
            used_custom_config=used_custom,
            timed_out=timed_out,
        )
