"""Offline skill archive (.zip / .skill / SKILL.md) parser and security validator."""

from __future__ import annotations

import io
import zipfile
from pathlib import PurePosixPath

from backend.app.domains.skills import archive_extractor as ae
from backend.app.domains.skills import frontmatter as fm_mod
from backend.app.shared.errors import DomainError

MAX_UPLOAD_BYTES = 10 * 1024 * 1024
_SKIP_PARTS = frozenset({
    "__MACOSX", ".git", "node_modules", "dist", "build", "__pycache__",
})
_ZIP_SYMLINK_MODE = 0o120000
_ZIP_MAGIC = b"PK\x03\x04"
_Cand = tuple[str, fm_mod.ParsedSkillFrontmatter, str]


def _read_zip_member(
    zf: zipfile.ZipFile, member_info: zipfile.ZipInfo, cap: int, total_cap: int
) -> bytes:
    out = bytearray()
    with zf.open(member_info, "r") as fh:
        while chunk := fh.read(65536):
            out.extend(chunk)
            if len(out) > cap or len(out) > total_cap:
                raise DomainError("Uploaded skill exceeds size cap.", 413, "SKILL_TOO_LARGE")
    return bytes(out)


def _strip_common_root(par: str, common_root: str | None) -> str:
    if not common_root or not par:
        return par
    if par == common_root:
        return ""
    pfx = f"{common_root}/"
    return par[len(pfx) :] if par.startswith(pfx) else par


def _rank_candidate(par: str, common_root: str | None) -> tuple[int, int, str]:
    stripped = _strip_common_root(par, common_root)
    return ae.skill_dir_priority_rank(stripped)


def _parse_single_md(raw_bytes: bytes) -> ae.ExtractedSkillPackage:
    if len(raw_bytes) > fm_mod.MAX_SKILL_FILE_SIZE:
        raise DomainError("SKILL.md exceeds size limit.", 413, "SKILL_TOO_LARGE")
    try:
        text = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise DomainError(
            "SKILL.md must be valid UTF-8 text.", 400, "INVALID_SKILL_METADATA"
        ) from exc
    try:
        fm = fm_mod.parse_skill_frontmatter(text, strict_name=True)
    except ValueError as exc:
        raise DomainError(str(exc), 400, "INVALID_SKILL_METADATA") from exc
    return ae.ExtractedSkillPackage(
        source="local-upload",
        skill_id=fm.name,
        name=fm.name,
        description=fm.description,
        license=fm.license,
        compatibility=fm.compatibility,
        skill_md=text,
        files={"SKILL.md": raw_bytes},
    )


def _select_upload_candidate(
    cands: list[_Cand], *, skill_id: str | None
) -> _Cand:
    if skill_id and (t := skill_id.strip()):
        for cand in cands:
            dir_name = PurePosixPath(cand[0]).name if cand[0] else ""
            if t in {dir_name, cand[1].name}:
                return cand
        raise DomainError(f"Skill '{t}' not found in uploaded archive.", 404, "SKILL_NOT_FOUND")
    if len(cands) == 1:
        return cands[0]
    raise DomainError(
        "Multiple skills found in uploaded archive.",
        400,
        "AMBIGUOUS_SKILL_SOURCE",
        {"candidates": [c[1].name for c in cands]},
    )


def _parse_zip_package(raw_bytes: bytes, *, skill_id: str | None) -> ae.ExtractedSkillPackage:
    buffered: dict[str, bytes] = {}
    cands: list[_Cand] = []
    top_roots: set[str] = set()
    saw_skill_md = False
    invalid_md_err = ""
    total_buf = members = 0

    try:
        with zipfile.ZipFile(io.BytesIO(raw_bytes), mode="r") as zf:
            for info in zf.infolist():
                members += 1
                if members > ae.MAX_ARCHIVE_MEMBERS:
                    raise DomainError("Too many archive members.", 413, "SKILL_TOO_LARGE")
                raw = info.filename
                if not raw or "\x00" in raw or "\\" in raw or raw.startswith("/"):
                    raise DomainError("Unsafe archive path.", 400, "UNSAFE_SKILL_ARCHIVE")
                if ((info.external_attr >> 16) & 0o170000) == _ZIP_SYMLINK_MODE:
                    raise DomainError(
                        "Symlinks are disallowed in skill uploads.", 400, "UNSAFE_SKILL_ARCHIVE"
                    )
                raw_parts = PurePosixPath(raw).parts
                if ".." in raw_parts or (raw_parts and ":" in raw_parts[0]):
                    raise DomainError("Unsafe archive path.", 400, "UNSAFE_SKILL_ARCHIVE")
                if info.is_dir():
                    continue
                clean = [p for p in raw_parts if p not in ("", ".")]
                if not clean or clean[-1] == ".DS_Store" or (set(clean) & _SKIP_PARTS):
                    continue
                top_roots.add(clean[0])
                rel = "/".join(clean)
                p = PurePosixPath(rel)
                is_md = p.name == "SKILL.md"
                par = "" if str(p.parent) == "." else str(p.parent)
                cap = fm_mod.MAX_SKILL_FILE_SIZE if is_md else ae.MAX_EXTRACTED_BYTES
                remaining_cap = ae.MAX_TOTAL_BUFFERED_BYTES - total_buf
                if info.file_size > cap or info.file_size > remaining_cap:
                    raise DomainError("Uploaded skill exceeds size cap.", 413, "SKILL_TOO_LARGE")
                payload = _read_zip_member(zf, info, cap, remaining_cap)
                total_buf += len(payload)
                buffered[rel] = payload
                if is_md:
                    saw_skill_md = True
                    try:
                        txt = payload.decode("utf-8")
                        fm = fm_mod.parse_skill_frontmatter(txt, strict_name=True)
                        cands.append((par, fm, txt))
                    except (UnicodeDecodeError, ValueError) as exc:
                        invalid_md_err = str(exc)
    except DomainError:
        raise
    except (zipfile.BadZipFile, OSError, EOFError) as exc:
        raise DomainError(
            "Corrupt or unreadable zip archive.", 400, "INVALID_SKILL_ARCHIVE"
        ) from exc

    if not saw_skill_md:
        raise DomainError("No SKILL.md found in uploaded archive.", 404, "SKILL_NOT_FOUND")
    if not cands:
        raise DomainError(
            f"Invalid SKILL.md frontmatter: {invalid_md_err or 'metadata error.'}",
            400,
            "INVALID_SKILL_METADATA",
        )

    common_root = next(iter(top_roots)) if len(top_roots) == 1 else None
    cands.sort(key=lambda c: _rank_candidate(c[0], common_root))
    sel_dir, fm, sel_md = _select_upload_candidate(cands, skill_id=skill_id)
    pfx = f"{sel_dir}/" if sel_dir else ""
    files: dict[str, bytes] = {}
    total_bytes = 0
    for rel, raw_b in sorted(buffered.items()):
        if pfx and not rel.startswith(pfx):
            continue
        if len(files) >= ae.MAX_SKILL_FILE_COUNT:
            raise DomainError("Exceeds max file count.", 413, "SKILL_TOO_MANY_FILES")
        total_bytes += len(raw_b)
        if total_bytes > ae.MAX_EXTRACTED_BYTES:
            raise DomainError("Exceeds max extracted size.", 413, "SKILL_TOO_LARGE")
        files[rel[len(pfx) :]] = raw_b

    return ae.ExtractedSkillPackage(
        source="local-upload",
        skill_id=fm.name,
        name=fm.name,
        description=fm.description,
        license=fm.license,
        compatibility=fm.compatibility,
        skill_md=sel_md,
        files=files,
    )


def parse_uploaded_skill(
    filename: str, raw_bytes: bytes, *, skill_id: str | None = None
) -> ae.ExtractedSkillPackage:
    """Parse an uploaded `.zip`, `.skill`, or `SKILL.md` file into a validated skill package."""
    if not raw_bytes:
        raise DomainError("Uploaded file is empty.", 400, "INVALID_SKILL_ARCHIVE")
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise DomainError("Uploaded file exceeds 10 MiB limit.", 413, "SKILL_TOO_LARGE")
    low = (filename or "").strip().lower()
    if low.endswith(".md"):
        return _parse_single_md(raw_bytes)
    if low.endswith((".zip", ".skill")) or raw_bytes.startswith(_ZIP_MAGIC):
        return _parse_zip_package(raw_bytes, skill_id=skill_id)
    raise DomainError(
        "Unsupported skill upload format. Upload .zip, .skill, or SKILL.md.",
        400,
        "INVALID_SKILL_ARCHIVE",
    )
