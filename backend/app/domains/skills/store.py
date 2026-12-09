from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import shutil
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from backend.app.domains.skills import entities as e
from backend.app.domains.skills import frontmatter as fm_mod
from backend.app.domains.skills import registry_client as rc
from backend.app.domains.skills.upload_parser import parse_uploaded_skill
from backend.app.shared import fs
from backend.app.shared.errors import DomainError, InvalidWorkspaceError, PathEscapeError

logger = logging.getLogger(__name__)
PROVENANCE_FILENAME = ".skill-meta.json"
SKILL_SETTINGS_FILENAME = "skill-settings.json"


def _validate_ws(ws_path: str | None) -> Path:
    if not ws_path or not ws_path.strip():
        raise InvalidWorkspaceError(ws_path or "", "Workspace path is required")
    if not (res := Path(ws_path).expanduser().resolve()).is_dir():
        raise InvalidWorkspaceError(str(res))
    return res


def _safe_name(name: str) -> str:
    try:
        return fm_mod.validate_skill_name(name)
    except ValueError as exc:
        raise DomainError(str(exc), 400, "INVALID_SKILL_NAME") from exc


def _checked_dir(root: Path, name: str) -> Path:
    r = root.resolve()
    if (cand := r / name).is_symlink():
        raise DomainError("Refusing symlinked skill directory.", 403, "UNSAFE_SKILL_PATH")
    if (res := cand.resolve()).parent != r:
        raise PathEscapeError(name)
    return res


def _read_entry(
    sdir: Path, *, scope: e.SkillScope, label: str, deletable: bool, disabled: frozenset[str]
) -> e.InstalledSkill | None:
    md = sdir / "SKILL.md"
    if sdir.is_symlink() or not sdir.is_dir() or md.is_symlink() or not md.is_file():
        return None
    try:
        if md.stat().st_size > fm_mod.MAX_SKILL_FILE_SIZE:
            return None
        fm = fm_mod.parse_skill_frontmatter(md.read_text("utf-8"), strict_name=False)
    except (OSError, ValueError) as exc:
        logger.warning("Skipping unreadable skill at %s: %s", md, exc)
        return None
    prov, ts = {}, None
    with contextlib.suppress(OSError, ValueError):
        if (pp := sdir / PROVENANCE_FILENAME).is_file():
            prov = r if isinstance(r := json.loads(pp.read_text("utf-8")), dict) else {}
    if isinstance(rts := prov.get("installed_at"), str) and rts.strip():
        with contextlib.suppress(ValueError):
            ts = datetime.fromisoformat(rts)
    return e.InstalledSkill(
        name=fm.name, description=fm.description, scope=scope, source_label=label,
        path=f"/skills/{sdir.name}/SKILL.md", deletable=deletable, editable=deletable,
        enabled=(fm.name not in disabled), license=fm.license, compatibility=fm.compatibility,
        origin_source=v if isinstance(v := prov.get("source"), str) else None,
        origin_skill_id=v if isinstance(v := prov.get("skill_id"), str) else None,
        origin_url=v if isinstance(v := prov.get("url"), str) else None, installed_at=ts,
    )


def _write_pkg(
    target_root: Path, pkg: rc.ExtractedSkillPackage, *, scope: e.SkillScope, label: str,
    overwrite: bool = True,
) -> e.InstalledSkill:
    sname, root = fm_mod.validate_skill_name(pkg.name), target_root.resolve()
    root.mkdir(parents=True, exist_ok=True)
    target = _checked_dir(root, sname)
    if not overwrite and target.exists():
        raise DomainError(
            f"Skill '{sname}' already exists in '{scope}' scope.",
            409, "SKILL_EXISTS", {"name": sname, "scope": scope},
        )
    now = datetime.now(UTC)
    if pkg.origin_url:
        url: str | None = pkg.origin_url
    elif pkg.source == "local-upload":
        url = None
    else:
        url = f"https://skills.sh/{pkg.source}/{pkg.skill_id}"
    prov = {
        "source": pkg.source, "skill_id": pkg.skill_id, "name": sname,
        "scope": scope, "installed_at": now.isoformat(), **({"url": url} if url else {}),
    }
    tmp, bak = root / f".tmp-{sname}-{uuid.uuid4().hex[:8]}", None
    try:
        tmp.mkdir(parents=True, exist_ok=False)
        rtmp = tmp.resolve()
        for rel, content in pkg.files.items():
            if not (dest := (rtmp / rel).resolve()).is_relative_to(rtmp):
                raise PathEscapeError(rel)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(content)
        (rtmp / PROVENANCE_FILENAME).write_text(json.dumps(prov, indent=2) + "\n", "utf-8")
        if target.exists():
            bak = root / f".bak-{sname}-{uuid.uuid4().hex[:8]}"
            target.rename(bak)
        tmp.rename(target)
        if bak is not None:
            shutil.rmtree(bak, ignore_errors=True)
    except Exception:
        shutil.rmtree(tmp, ignore_errors=True)
        if bak is not None and bak.exists() and not target.exists():
            bak.rename(target)
        raise
    return e.InstalledSkill(
        name=sname, description=pkg.description, scope=scope, source_label=label,
        path=f"/skills/{sname}/SKILL.md", deletable=True, editable=True, enabled=True,
        license=pkg.license, compatibility=pkg.compatibility, origin_source=pkg.source,
        origin_skill_id=pkg.skill_id, origin_url=url, installed_at=now,
    )


@dataclass(frozen=True)
class SkillUploadRequest:
    """Validated upload payload for installing a local skill archive or SKILL.md."""

    filename: str
    raw_bytes: bytes
    scope: Literal["global", "workspace"]
    workspace_path: str | None = None
    overwrite: bool = False
    skill_id: str | None = None


class SkillStore:
    def __init__(
        self, *, bundled_dir: Path, global_dir: Path, registry_client: rc.SkillsRegistryProtocol,
        project_settings_root: Path | None = None,
    ) -> None:
        self._bundled_dir, self._global_dir = bundled_dir.resolve(), global_dir.resolve()
        self._registry = registry_client
        self._settings_root = project_settings_root.resolve() if project_settings_root else None

    def _settings_file(self, project_id: str) -> Path:
        if self._settings_root is None:
            raise DomainError(
                "Per-project skill settings storage is not configured.",
                500, "SKILL_SETTINGS_UNAVAILABLE",
            )
        return fs.safe_child_dir(self._settings_root, project_id) / SKILL_SETTINGS_FILENAME

    def get_disabled_skills(self, project_id: str | None) -> frozenset[str]:
        if not project_id or not project_id.strip() or self._settings_root is None:
            return frozenset()
        with contextlib.suppress(PathEscapeError, OSError, ValueError):
            path = fs.safe_child_dir(self._settings_root, project_id) / SKILL_SETTINGS_FILENAME
            if path.is_file():
                raw = json.loads(path.read_text("utf-8"))
                vals = raw.get("disabled_skills") if isinstance(raw, dict) else None
                if isinstance(vals, list):
                    return frozenset(
                        str(x).strip() for x in vals if isinstance(x, str) and x.strip()
                    )
        return frozenset()

    def is_guard_enabled(
        self,
        project_id: str | None,
        guard_name: str,
        workspace_path: str | None = None,
    ) -> bool:
        """Return True if any enabled active skill declares `metadata.guard == guard_name`."""
        roots: list[tuple[Path, Path]] = [(self._bundled_dir, self._bundled_dir)]
        if self._global_dir != self._bundled_dir:
            roots.append((self._global_dir, self._global_dir))
        if workspace_path and workspace_path.strip():
            ws = Path(workspace_path).expanduser().resolve()
            if ws.is_dir():
                roots.extend(
                    ((ws / ".claude" / "skills", ws), (ws / ".agents" / "skills", ws))
                )
        active: dict[str, fm_mod.ParsedSkillFrontmatter] = {}
        seen_roots: set[Path] = set()
        for cand, bound in roots:
            if cand.is_symlink():
                continue
            with contextlib.suppress(OSError):
                root = cand.resolve()
                bound_res = bound.resolve()
                if not root.is_dir() or not root.is_relative_to(bound_res) or root in seen_roots:
                    continue
                seen_roots.add(root)
                for entry in sorted(root.iterdir(), key=lambda p: p.name):
                    if entry.name.startswith(".") or entry.is_symlink():
                        continue
                    res = entry.resolve()
                    md = res / "SKILL.md"
                    is_valid_dir = res.is_dir() and res.is_relative_to(root)
                    if not is_valid_dir or md.is_symlink() or not md.is_file():
                        continue
                    with contextlib.suppress(OSError, ValueError):
                        if md.stat().st_size > fm_mod.MAX_SKILL_FILE_SIZE:
                            continue
                        raw_md = md.read_text("utf-8")
                        fm = fm_mod.parse_skill_frontmatter(raw_md, strict_name=False)
                        active[fm.name] = fm
        for disabled_name in self.get_disabled_skills(project_id):
            active.pop(disabled_name, None)
        return any(fm.metadata.get("guard") == guard_name for fm in active.values())

    def set_skill_enabled(self, project_id: str, name: str, enabled: bool) -> list[str]:
        sname = _safe_name(name)
        path = self._settings_file(project_id)
        disabled = set(self.get_disabled_skills(project_id))
        if enabled:
            disabled.discard(sname)
        else:
            disabled.add(sname)
        ordered = sorted(disabled)
        fs.atomic_write(path, json.dumps({"disabled_skills": ordered}, indent=2) + "\n")
        return ordered

    async def browse_catalog(
        self, *, tab: e.CatalogTab = "all-time", page: int = 0
    ) -> e.SkillCatalogPage:
        return await self._registry.browse(tab=tab, page=page)

    async def search_catalog(self, *, query: str, limit: int = 20) -> list[e.RemoteSkillSummary]:
        return await self._registry.search(query=query, limit=limit)

    async def preview_remote(
        self, *, source: str, skill_id: str | None = None
    ) -> e.SkillPreview:
        return await self._registry.preview_remote_skill(source=source, skill_id=skill_id)

    async def inspect_github(self, *, url: str) -> e.GitHubInspectResponse:
        return await self._registry.inspect_github_url(url)

    async def install_from_github(
        self, req: e.GitHubBatchInstallRequest
    ) -> e.GitHubBatchInstallResponse:
        root, lbl = self._managed_root(req.scope, req.workspace_path)
        source, ref, pkgs = await self._registry.fetch_github_skills(req.url, req.skill_ids)
        installed: list[e.InstalledSkill] = []
        for pkg in pkgs:
            inst = await asyncio.to_thread(
                _write_pkg, root, pkg, scope=req.scope, label=lbl, overwrite=req.overwrite
            )
            installed.append(inst)
            logger.info(
                "skills.installed_github",
                extra={
                    "event": "skills.installed_github",
                    "skill_name": inst.name,
                    "scope": inst.scope,
                    "source": pkg.source,
                    "skill_id": pkg.skill_id,
                },
            )
        return e.GitHubBatchInstallResponse(source=source, ref=ref, installed=installed)

    def _managed_root(
        self, scope: Literal["global", "workspace"], ws_path: str | None
    ) -> tuple[Path, str]:
        if scope == "workspace":
            return (_validate_ws(ws_path) / ".agents/skills").resolve(), ".agents/skills"
        return self._global_dir.resolve(), "global"

    def _roots(
        self, scope: e.SkillScope | None, ws: str | None, *, strict_ws: bool = False
    ) -> list[tuple[Path, e.SkillScope, str, bool]]:
        out: list[tuple[Path, e.SkillScope, str, bool]] = []
        if scope in (None, "bundled"):
            out.append((self._bundled_dir, "bundled", "bundled", False))
        if scope in (None, "global"):
            out.append((self._global_dir, "global", "global", True))
        if scope in (None, "workspace"):
            w = (
                _validate_ws(ws) if strict_ws
                else (Path(ws).expanduser().resolve() if ws and ws.strip() else None)
            )
            if w and w.is_dir():
                out += [
                    (w / ".agents/skills", "workspace", ".agents/skills", True),
                    (w / ".claude/skills", "workspace", ".claude/skills", False),
                ]
        return out

    def list_installed(
        self, workspace_path: str | None = None, *, project_id: str | None = None
    ) -> list[e.InstalledSkill]:
        dis = self.get_disabled_skills(project_id)
        return [
            it for root, sc, lbl, dl in self._roots(None, workspace_path) if root.is_dir()
            for ch in sorted(root.iterdir(), key=lambda p: p.name) if not ch.name.startswith(".")
            and (it := _read_entry(ch, scope=sc, label=lbl, deletable=dl, disabled=dis))
        ]

    def get_installed_detail(
        self, scope: e.SkillScope, name: str, workspace_path: str | None = None,
        *, project_id: str | None = None,
    ) -> e.InstalledSkillDetail:
        sname, dis = _safe_name(name), self.get_disabled_skills(project_id)
        for root, _, lbl, dl in self._roots(scope, workspace_path, strict_ws=scope == "workspace"):
            if not root.is_dir() or (target := root.resolve() / sname).is_symlink():
                continue
            res, md = target.resolve(), target.resolve() / "SKILL.md"
            if res.parent == root.resolve() and md.is_file() and (
                s := _read_entry(res, scope=scope, label=lbl, deletable=dl, disabled=dis)
            ):
                files = sorted(
                    p.relative_to(res).as_posix() for p in res.rglob("*")
                    if p.is_file() and not p.is_symlink() and p.name != PROVENANCE_FILENAME
                )
                txt = md.read_text("utf-8", errors="replace")
                return e.InstalledSkillDetail(**s.model_dump(), content=txt, files=files)
        raise DomainError(f"Skill '{sname}' not found in '{scope}'.", 404, "SKILL_NOT_FOUND")

    async def install(self, req: e.SkillInstallRequest) -> e.InstalledSkill:
        root, lbl = self._managed_root(req.scope, req.workspace_path)
        pkg = await self._registry.fetch_skill_archive(req.source, req.skill_id)
        inst = await asyncio.to_thread(_write_pkg, root, pkg, scope=req.scope, label=lbl)
        logger.info("skills.installed", extra={
            "event": "skills.installed", "skill_name": inst.name,
            "scope": inst.scope, "source": pkg.source, "skill_id": pkg.skill_id,
        })
        return inst

    async def upload(self, request: SkillUploadRequest) -> e.InstalledSkill:
        root, label = self._managed_root(request.scope, request.workspace_path)
        pkg = await asyncio.to_thread(
            parse_uploaded_skill, request.filename, request.raw_bytes, skill_id=request.skill_id
        )
        installed = await asyncio.to_thread(
            _write_pkg, root, pkg, scope=request.scope, label=label, overwrite=request.overwrite
        )
        logger.info("skills.uploaded", extra={
            "event": "skills.uploaded", "skill_name": installed.name,
            "scope": installed.scope, "upload_filename": request.filename,
        })
        return installed

    async def update_content(
        self, scope: e.SkillScope, name: str, content: str, workspace_path: str | None = None,
        *, project_id: str | None = None,
    ) -> e.InstalledSkillDetail:
        if scope == "bundled":
            raise DomainError("Bundled skills are read-only.", 403, "BUNDLED_SKILL_PROTECTED")
        sname = _safe_name(name)
        root, _ = self._managed_root(scope, workspace_path)
        res = _checked_dir(root, sname)
        md = res / "SKILL.md"
        if md.is_symlink() or not md.is_file():
            raise DomainError(f"Skill '{sname}' not found in '{scope}'.", 404, "SKILL_NOT_FOUND")
        try:
            fm = fm_mod.parse_skill_frontmatter(content, strict_name=True)
        except ValueError as exc:
            raise DomainError(str(exc), 400, "INVALID_SKILL_METADATA") from exc
        if fm.name != sname:
            raise DomainError(
                f"Skill frontmatter name '{fm.name}' must match '{sname}'.",
                400, "INVALID_SKILL_NAME",
            )
        await asyncio.to_thread(fs.atomic_write, md, content)
        return await asyncio.to_thread(
            self.get_installed_detail, scope, sname, workspace_path, project_id=project_id
        )

    async def delete(
        self, scope: e.SkillScope, name: str, workspace_path: str | None = None
    ) -> None:
        if scope == "bundled":
            raise DomainError("Bundled skills are read-only.", 403, "BUNDLED_SKILL_PROTECTED")
        sname = _safe_name(name)
        if not (res := _checked_dir(self._managed_root(scope, workspace_path)[0], sname)).is_dir():
            raise DomainError(f"Skill '{sname}' not found in '{scope}'.", 404, "SKILL_NOT_FOUND")
        await asyncio.to_thread(shutil.rmtree, res)
        logger.info(
            "skills.deleted", extra={"event": "skills.deleted", "skill_name": sname, "scope": scope}
        )
