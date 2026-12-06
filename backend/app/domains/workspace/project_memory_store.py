"""Per-project persistent AGENTS.md memory store."""

from __future__ import annotations

import contextlib
import shutil
from datetime import UTC, datetime
from pathlib import Path

from backend.app.domains.workspace.entities import Project, ProjectMemory
from backend.app.shared import fs
from backend.app.shared.errors import DomainError

MAX_PROJECT_MEMORY_BYTES = 32 * 1024
_MEMORY_FILENAME = "AGENTS.md"


class ProjectMemoryStore:
    """Manage project-scoped memory markdown files isolated by project ID."""

    def __init__(self, memories_root: Path) -> None:
        self._projects_root = (memories_root.resolve() / "projects").resolve()

    def project_dir(self, project_id: str) -> Path:
        return fs.safe_child_dir(self._projects_root, project_id)

    def memory_file(self, project_id: str) -> Path:
        return self.project_dir(project_id) / _MEMORY_FILENAME

    def read(self, project_id: str) -> tuple[str, datetime | None]:
        path = self.memory_file(project_id)
        with contextlib.suppress(FileNotFoundError):
            if path.is_file():
                ts = datetime.fromtimestamp(path.stat().st_mtime, tz=UTC)
                return path.read_text("utf-8", errors="replace"), ts
        return "", None

    def write(self, project_id: str, content: str) -> tuple[str, datetime]:
        encoded = content.encode("utf-8")
        if len(encoded) > MAX_PROJECT_MEMORY_BYTES:
            msg = f"Project memory exceeds maximum size of {MAX_PROJECT_MEMORY_BYTES} bytes."
            det: dict[str, object] = {
                "max_bytes": MAX_PROJECT_MEMORY_BYTES, "actual_bytes": len(encoded)
            }
            raise DomainError(msg, 400, "PROJECT_MEMORY_TOO_LARGE", det)
        target = self.memory_file(project_id)
        fs.atomic_write(target, encoded)
        return content, datetime.fromtimestamp(target.stat().st_mtime, tz=UTC)

    def clear(self, project_id: str) -> None:
        self.memory_file(project_id).unlink(missing_ok=True)

    def delete_project_dir(self, project_id: str) -> None:
        if (target := self.project_dir(project_id)) != self._projects_root and target.is_dir():
            shutil.rmtree(target)

    def to_entity(self, proj: Project, content: str | None = None) -> ProjectMemory:
        txt, ts = self.read(proj.id) if content is None else self.write(proj.id, content)
        return ProjectMemory(
            project_id=proj.id, content=txt, updated_at=ts,
            has_repo_agents_md=(Path(proj.path) / _MEMORY_FILENAME).is_file(),
            max_bytes=MAX_PROJECT_MEMORY_BYTES,
        )
