from __future__ import annotations

import os
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Literal, cast

APP_NAME: Final[str] = "Anvil"
SqliteJournalMode = Literal["WAL", "DELETE", "TRUNCATE", "PERSIST", "MEMORY", "OFF"]
_MODES = frozenset({"WAL", "DELETE", "TRUNCATE", "PERSIST", "MEMORY", "OFF"})

def normalize_sqlite_journal_mode(raw: str | None) -> SqliteJournalMode:
    if not raw or not raw.strip():
        return "WAL"
    if (cleaned := raw.strip().upper()) not in _MODES:
        msg = f"Unsupported SQLITE_JOURNAL_MODE='{raw}' (valid: {', '.join(sorted(_MODES))})."
        raise RuntimeError(msg)
    return cast(SqliteJournalMode, cleaned)

@dataclass(frozen=True)
class AppConfig:
    data_dir: Path
    sqlite_path: Path
    artifacts_root: Path
    bundled_skills_dir: Path
    default_workspace_path: Path
    frontend_dist_dir: Path
    ui_lint_dir: Path | None = None
    sqlite_journal_mode: SqliteJournalMode = "WAL"
    max_recursion_limit: int = 1500
    soft_step_limit: int = 300
    explorer_max_steps: int = 35
    reviewer_max_steps: int = 40
    workspace_lease_wait_s: float = 30.0
    max_session_checkpoints: int = 30
    max_cached_sessions: int = 64
    @classmethod
    def for_data_dir(
        cls, data_dir: Path, *, default_workspace_path: Path | None = None,
        bundled_skills_dir: Path | None = None, frontend_dist_dir: Path | None = None,
        ui_lint_dir: Path | None = None,
        sqlite_journal_mode: str | None = None,
    ) -> AppConfig:
        res, repo = data_dir.expanduser().resolve(), Path(__file__).resolve().parents[3]
        builtin = Path(__file__).resolve().parents[1] / "domains/skills/builtin"
        rec = os.environ.get("MAX_RECURSION_LIMIT", "").strip()
        max_rec = max(20, int(rec)) if rec.isdigit() else 1500
        s_env = os.environ.get("SOFT_STEP_LIMIT", "").strip()
        soft_lim = max(4, int(s_env)) if s_env.isdigit() else max(4, min(300, (max_rec - 20) // 5))
        cp_env = os.environ.get("MAX_SESSION_CHECKPOINTS", "").strip()
        max_cp = max(1, int(cp_env)) if cp_env.isdigit() else 30
        cs_env = os.environ.get("MAX_CACHED_SESSIONS", "").strip()
        max_cs = max(1, int(cs_env)) if cs_env.isdigit() else 64
        return cls(
            data_dir=res, sqlite_path=res / "sessions.db", artifacts_root=res / "artifacts",
            bundled_skills_dir=(bundled_skills_dir or builtin).resolve(),
            default_workspace_path=(default_workspace_path or repo).resolve(),
            frontend_dist_dir=(frontend_dist_dir or repo / "frontend/dist").resolve(),
            ui_lint_dir=(ui_lint_dir or repo / "tools/ui-lint").resolve(),
            sqlite_journal_mode=normalize_sqlite_journal_mode(sqlite_journal_mode),
            max_recursion_limit=max_rec, soft_step_limit=soft_lim,
            max_session_checkpoints=max_cp, max_cached_sessions=max_cs,
        )
    @classmethod
    def from_repo_root(cls, repo_root: Path | None = None) -> AppConfig:
        root = (repo_root or Path(__file__).resolve().parents[3]).resolve()
        raw = os.environ.get("DATA_DIR", "").strip()
        t = Path(raw).expanduser() if raw else root / ".data"
        return cls.for_data_dir(
            t if t.is_absolute() else root / t, default_workspace_path=root,
            frontend_dist_dir=root / "frontend/dist",
            ui_lint_dir=root / "tools/ui-lint",
            sqlite_journal_mode=os.environ.get("SQLITE_JOURNAL_MODE"),
        )
    @property
    def skills_root(self) -> Path:
        return self.data_dir / "skills"
    @property
    def memories_root(self) -> Path:
        return self.data_dir / "memories"
    @property
    def checkpoints_root(self) -> Path:
        return self.data_dir / "checkpoints"
    @property
    def attachments_root(self) -> Path:
        return self.data_dir / "attachments"
    @property
    def worktrees_root(self) -> Path:
        return self.data_dir / "worktrees"
    def ensure_directories(self) -> None:
        try:
            for d in (
                self.data_dir, self.artifacts_root, self.skills_root,
                self.memories_root, self.checkpoints_root,
            ):
                d.mkdir(parents=True, exist_ok=True)
                if not d.is_dir():
                    raise RuntimeError(f"Storage path is not a directory: {d}")
        except OSError as exc:
            raise RuntimeError(f"Failed DATA_DIR '{self.data_dir}': {exc}") from exc
    def verify_storage_writable(self) -> None:
        probe = self.data_dir / f".write-probe-{os.getpid()}-{uuid.uuid4().hex[:8]}"
        try:
            fd = os.open(probe, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            try:
                os.write(fd, b"ok")
                os.fsync(fd)
            finally:
                os.close(fd)
            probe.unlink()
        except OSError as exc:
            raise RuntimeError(f"DATA_DIR '{self.data_dir}' is not writable: {exc}") from exc
