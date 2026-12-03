from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import shutil
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from backend.app.domains.skills import entities as e
from backend.app.domains.skills import frontmatter as fm_mod
from backend.app.domains.skills import registry_client as rc
from backend.app.shared.errors import DomainError, InvalidWorkspaceError, PathEscapeError

logger = logging.getLogger(__name__)
PROVENANCE_FILENAME = ".skill-meta.json"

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
    sdir: Path, *, scope: e.SkillScope, label: str, deletable: bool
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
        path=f"/skills/{sdir.name}/SKILL.md", deletable=deletable,
        license=fm.license, compatibility=fm.compatibility,
        origin_source=v if isinstance(v := prov.get("source"), str) else None,
        origin_skill_id=v if isinstance(v := prov.get("skill_id"), str) else None,
        origin_url=v if isinstance(v := prov.get("url"), str) else None, installed_at=ts,
    )
def _write_pkg(
    target_root: Path, pkg: rc.ExtractedSkillPackage, *, scope: e.SkillScope, label: str
) -> e.InstalledSkill:
    sname, root = fm_mod.validate_skill_name(pkg.name), target_root.resolve()
    root.mkdir(parents=True, exist_ok=True)
    target = _checked_dir(root, sname)
    now, url = datetime.now(UTC), f"https://skills.sh/{pkg.source}/{pkg.skill_id}"
    prov = {
        "source": pkg.source, "skill_id": pkg.skill_id, "name": sname,
        "scope": scope, "installed_at": now.isoformat(), "url": url,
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
        path=f"/skills/{sname}/SKILL.md", deletable=True, license=pkg.license,
        compatibility=pkg.compatibility, origin_source=pkg.source,
        origin_skill_id=pkg.skill_id, origin_url=url, installed_at=now,
    )

class SkillStore:
    def __init__(
        self, *, bundled_dir: Path, global_dir: Path, registry_client: rc.SkillsRegistryProtocol
    ) -> None:
        self._bundled_dir, self._global_dir = bundled_dir.resolve(), global_dir.resolve()
        self._registry = registry_client

    async def browse_catalog(
        self, *, tab: e.CatalogTab = "all-time", page: int = 0
    ) -> e.SkillCatalogPage:
        return await self._registry.browse(tab=tab, page=page)

    async def search_catalog(self, *, query: str, limit: int = 20) -> list[e.RemoteSkillSummary]:
        return await self._registry.search(query=query, limit=limit)

    async def preview_remote(
        self, *, source: str, skill_id: str | None = None
    ) -> e.SkillPreview:
        src, sid = rc.normalize_skill_source_input(source, skill_id)
        return await self._registry.preview_remote_skill(source=src, skill_id=sid)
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
    def list_installed(self, workspace_path: str | None = None) -> list[e.InstalledSkill]:
        return [
            it for root, sc, lbl, dl in self._roots(None, workspace_path) if root.is_dir()
            for ch in sorted(root.iterdir(), key=lambda p: p.name) if not ch.name.startswith(".")
            and (it := _read_entry(ch, scope=sc, label=lbl, deletable=dl))
        ]
    def get_installed_detail(
        self, scope: e.SkillScope, name: str, workspace_path: str | None = None
    ) -> e.InstalledSkillDetail:
        sname = _safe_name(name)
        for root, _, lbl, dl in self._roots(scope, workspace_path, strict_ws=scope == "workspace"):
            if not root.is_dir() or (target := root.resolve() / sname).is_symlink():
                continue
            res, md = target.resolve(), target.resolve() / "SKILL.md"
            if res.parent == root.resolve() and md.is_file() and (
                s := _read_entry(res, scope=scope, label=lbl, deletable=dl)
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
        pkg = await self._registry.fetch_skill_archive(
            *rc.normalize_skill_source_input(req.source, req.skill_id)
        )
        inst = await asyncio.to_thread(_write_pkg, root, pkg, scope=req.scope, label=lbl)
        logger.info("skills.installed", extra={
            "event": "skills.installed", "skill_name": inst.name,
            "scope": inst.scope, "source": pkg.source, "skill_id": pkg.skill_id,
        })
        return inst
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
