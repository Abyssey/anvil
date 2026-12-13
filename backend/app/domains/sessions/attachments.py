"""Disk-backed image and text attachment store for multimodal chat turns and session forks."""

from __future__ import annotations

import base64
import json
import re
import shutil
import uuid
from collections.abc import Sequence
from contextlib import suppress
from pathlib import Path

from backend.app.domains.sessions import entities as e
from backend.app.shared import errors as err
from backend.app.shared import fs

MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024
MAX_TEXT_ATTACHMENT_BYTES = 512 * 1024
MAX_ATTACHMENTS_PER_MESSAGE = 4
_PER_TEXT_PROMPT_CHARS = 24_000
_TOTAL_TEXT_PROMPT_CHARS = 60_000
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_IMAGE_EXTS = frozenset({".png", ".jpg", ".jpeg", ".gif", ".webp"})
_TEXT_EXTS = frozenset({
    ".txt", ".md", ".markdown", ".json", ".jsonl", ".yaml", ".yml", ".toml",
    ".csv", ".tsv", ".log", ".xml", ".html", ".css", ".scss", ".js", ".jsx",
    ".mjs", ".cjs", ".ts", ".tsx", ".py", ".rs", ".go", ".java", ".kt",
    ".c", ".cc", ".cpp", ".h", ".hpp", ".sh", ".bash", ".zsh", ".sql",
    ".graphql", ".ini", ".cfg", ".conf", ".dockerfile",
})
_TEXT_FILENAMES = frozenset({"dockerfile", "makefile", "readme", "license"})


def _detect_image_type(raw: bytes) -> tuple[str, str] | None:
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return ("image/png", ".png")
    if raw.startswith(b"\xff\xd8\xff"):
        return ("image/jpeg", ".jpg")
    if raw.startswith((b"GIF87a", b"GIF89a")):
        return ("image/gif", ".gif")
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return ("image/webp", ".webp")
    return None


def _clean_filename(filename: str, fallback_ext: str) -> str:
    base = Path(filename or "").name.strip()
    cleaned = re.sub(r"[\x00-\x1f/\\]+", "_", base)[:120]
    return cleaned or f"image{fallback_ext}"


class SessionAttachmentStore:
    """Persist validated image blobs confined under `<DATA_DIR>/attachments/<session_id>/`."""

    def __init__(self, root: Path) -> None:
        self._root = root.expanduser().resolve()

    def _session_dir(self, session_id: str) -> Path:
        clean = session_id.strip()
        if not _ID_RE.fullmatch(clean):
            raise err.DomainError("Invalid session identifier.", 400, "INVALID_SESSION_ID")
        return fs.resolve_confined(self._root, clean, reject_root=True)

    @staticmethod
    def _validate_att_id(attachment_id: str) -> str:
        clean = attachment_id.strip()
        if not _ID_RE.fullmatch(clean):
            raise err.DomainError(
                f"Attachment '{attachment_id}' not found.", 404, "ATTACHMENT_NOT_FOUND"
            )
        return clean

    @staticmethod
    def _meta_path(sess_dir: Path, att_id: str) -> Path:
        return fs.resolve_confined(sess_dir, f"{att_id}.meta.json", reject_root=True)

    @staticmethod
    def _blob_path(sess_dir: Path, att_id: str, ext: str) -> Path:
        return fs.resolve_confined(sess_dir, f"{att_id}{ext}", reject_root=True)

    @staticmethod
    def _ext_for_mime(mime_type: str) -> str:
        return {
            "image/png": ".png",
            "image/jpeg": ".jpg",
            "image/gif": ".gif",
            "image/webp": ".webp",
            "text/plain": ".txt",
        }.get(mime_type, ".bin")

    @staticmethod
    def _classify_upload(filename: str, raw: bytes) -> tuple[str, str, str]:
        if not raw:
            raise err.DomainError("빈 파일은 업로드할 수 없습니다.", 400, "EMPTY_ATTACHMENT")
        detected = _detect_image_type(raw)
        if detected is not None:
            if len(raw) > MAX_ATTACHMENT_BYTES:
                raise err.DomainError(
                    "이미지는 파일당 최대 8MB까지 첨부할 수 있습니다.",
                    413,
                    "ATTACHMENT_TOO_LARGE",
                )
            mime_type, ext = detected
            return ("image", mime_type, ext)

        name_obj = Path(filename or "")
        ext_low = name_obj.suffix.lower()
        if ext_low in _IMAGE_EXTS:
            raise err.DomainError(
                "PNG, JPEG, WEBP, GIF 형식의 유효한 이미지 파일만 지원합니다.",
                415,
                "UNSUPPORTED_ATTACHMENT_TYPE",
            )
        if ext_low in _TEXT_EXTS or name_obj.name.lower() in _TEXT_FILENAMES:
            if len(raw) > MAX_TEXT_ATTACHMENT_BYTES:
                raise err.DomainError(
                    "텍스트/코드 파일은 파일당 최대 512KB까지 첨부할 수 있습니다.",
                    413,
                    "ATTACHMENT_TOO_LARGE",
                )
            if b"\x00" in raw:
                raise err.DomainError(
                    "바이너리 파일은 첨부할 수 없습니다.",
                    415,
                    "UNSUPPORTED_ATTACHMENT_TYPE",
                )
            try:
                raw.decode("utf-8")
            except UnicodeDecodeError as exc:
                raise err.DomainError(
                    "UTF-8 텍스트/코드 파일만 첨부할 수 있습니다.",
                    415,
                    "UNSUPPORTED_ATTACHMENT_TYPE",
                ) from exc
            return ("text", "text/plain", ".txt")

        raise err.DomainError(
            "지원하지 않는 파일 형식입니다. 이미지(PNG/JPEG/WEBP/GIF) 또는 "
            "텍스트·코드 파일을 첨부해주세요.",
            415,
            "UNSUPPORTED_ATTACHMENT_TYPE",
        )

    def save_upload(self, session_id: str, filename: str, raw: bytes) -> e.MessageAttachment:
        """Validate image or text upload, persist under session dir, and return metadata."""
        kind, mime_type, ext = self._classify_upload(filename, raw)
        sess_dir = self._session_dir(session_id)
        sess_dir.mkdir(parents=True, exist_ok=True)

        att_id = uuid.uuid4().hex[:12]
        safe_name = _clean_filename(filename, ext)
        blob_path = self._blob_path(sess_dir, att_id, ext)
        meta_path = self._meta_path(sess_dir, att_id)
        attachment = e.MessageAttachment(
            id=att_id,
            filename=safe_name,
            mime_type=mime_type,
            size_bytes=len(raw),
            url=f"/api/sessions/{session_id}/attachments/{att_id}",
            kind="text" if kind == "text" else "image",
        )
        blob_path.write_bytes(raw)
        fs.atomic_write(meta_path, attachment.model_dump_json())
        return attachment

    def resolve_attachment(self, session_id: str, attachment_id: str) -> tuple[Path, str]:
        """Resolve verified image blob path and MIME type, or raise 404."""
        sess_dir = self._session_dir(session_id)
        att_id = self._validate_att_id(attachment_id)
        meta_path = self._meta_path(sess_dir, att_id)
        if not meta_path.is_file():
            raise err.DomainError(
                f"Attachment '{att_id}' not found.", 404, "ATTACHMENT_NOT_FOUND"
            )
        try:
            meta = e.MessageAttachment.model_validate_json(meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise err.DomainError(
                f"Attachment '{att_id}' metadata is unreadable.", 404, "ATTACHMENT_NOT_FOUND"
            ) from exc
        ext = self._ext_for_mime(meta.mime_type)
        blob_path = self._blob_path(sess_dir, att_id, ext)
        if not blob_path.is_file():
            raise err.DomainError(
                f"Attachment '{att_id}' file missing.", 404, "ATTACHMENT_NOT_FOUND"
            )
        return blob_path, meta.mime_type

    def validate_attachments(
        self, session_id: str, attachment_ids: Sequence[str]
    ) -> list[str]:
        """Validate count and presence of *attachment_ids* without encoding blobs."""
        unique_ids = list(
            dict.fromkeys(aid.strip() for aid in attachment_ids if aid and aid.strip())
        )
        if len(unique_ids) > MAX_ATTACHMENTS_PER_MESSAGE:
            raise err.DomainError(
                f"메시지당 이미지는 최대 {MAX_ATTACHMENTS_PER_MESSAGE}개까지 첨부할 수 있습니다.",
                400,
                "TOO_MANY_ATTACHMENTS",
            )
        for att_id in unique_ids:
            self.resolve_attachment(session_id, att_id)
        return unique_ids

    def load_attachments_bundle(
        self, session_id: str, attachment_ids: Sequence[str]
    ) -> tuple[list[e.MessageAttachment], list[str], str]:
        """Load attachment metadata, image data URLs, and bounded text-attachment context."""
        unique_ids = self.validate_attachments(session_id, attachment_ids)
        sess_dir = self._session_dir(session_id)
        records: list[e.MessageAttachment] = []
        data_urls: list[str] = []
        text_sections: list[str] = []
        total_text_chars = 0
        for att_id in unique_ids:
            blob_path, mime = self.resolve_attachment(session_id, att_id)
            meta = e.MessageAttachment.model_validate_json(
                self._meta_path(sess_dir, att_id).read_text(encoding="utf-8")
            )
            records.append(meta)
            if meta.kind == "text" or mime == "text/plain":
                if total_text_chars >= _TOTAL_TEXT_PROMPT_CHARS:
                    continue
                content = blob_path.read_text(encoding="utf-8", errors="replace")
                remaining = _TOTAL_TEXT_PROMPT_CHARS - total_text_chars
                cap = min(_PER_TEXT_PROMPT_CHARS, remaining)
                clipped = content[:cap]
                total_text_chars += len(clipped)
                trunc_note = "\n[...truncated...]" if len(content) > cap else ""
                text_sections.append(
                    f'<attached_file name="{meta.filename}">\n'
                    f"{clipped}{trunc_note}\n</attached_file>"
                )
            else:
                b64 = base64.b64encode(blob_path.read_bytes()).decode("ascii")
                data_urls.append(f"data:{mime};base64,{b64}")
        text_ctx = (
            "<attached_files>\n" + "\n".join(text_sections) + "\n</attached_files>"
            if text_sections
            else ""
        )
        return records, data_urls, text_ctx

    def load_attachments_for_prompt(
        self, session_id: str, attachment_ids: Sequence[str]
    ) -> tuple[list[e.MessageAttachment], list[str]]:
        """Load attachment metadata and base64 data URLs for model invocation."""
        records, data_urls, _ = self.load_attachments_bundle(session_id, attachment_ids)
        return records, data_urls

    def copy_session_attachments(
        self,
        src_session_id: str,
        dst_session_id: str,
        attachments: Sequence[e.MessageAttachment],
    ) -> list[e.MessageAttachment]:
        """Duplicate persisted image blobs for forked sessions and rewrite their URLs."""
        if not attachments:
            return []
        dst_dir = self._session_dir(dst_session_id)
        copied: list[e.MessageAttachment] = []
        for att in attachments:
            with suppress(err.DomainError, OSError):
                src_blob, mime = self.resolve_attachment(src_session_id, att.id)
                dst_dir.mkdir(parents=True, exist_ok=True)
                ext = self._ext_for_mime(mime)
                dst_blob = self._blob_path(dst_dir, att.id, ext)
                if not dst_blob.exists():
                    shutil.copy2(src_blob, dst_blob)
                updated = att.model_copy(
                    update={"url": f"/api/sessions/{dst_session_id}/attachments/{att.id}"}
                )
                fs.atomic_write(
                    self._meta_path(dst_dir, att.id),
                    json.dumps(updated.model_dump(mode="json"), ensure_ascii=False),
                )
                copied.append(updated)
        return copied

    def delete_session_attachments(self, session_id: str) -> None:
        """Remove all attachment files owned by *session_id*."""
        with suppress(err.DomainError, OSError):
            sess_dir = self._session_dir(session_id)
            if sess_dir.is_dir():
                shutil.rmtree(sess_dir, ignore_errors=True)

    def prune_orphaned_sessions(
        self, valid_session_ids: set[str], *, active_session_ids: set[str] | None = None
    ) -> int:
        """Remove attachment folders whose session_id no longer exists in SQLite."""
        if not self._root.is_dir():
            return 0
        protected = valid_session_ids | (active_session_ids or set())
        removed = 0
        for entry in list(self._root.iterdir()):
            if not entry.is_dir() or entry.is_symlink() or entry.name in protected:
                continue
            shutil.rmtree(entry, ignore_errors=True)
            removed += 1
        return removed
