import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatErrorMessage } from "@/shared/errors";
import type { MessageAttachment, PendingAttachment } from "../types";
import {
  classifyAttachmentFile,
  MAX_COMPOSER_ATTACHMENTS,
} from "./ComposerAttachmentTray";

interface UseComposerAttachmentsParams {
  sessionId: string;
  composerRef: RefObject<HTMLElement | null>;
  isBlocked: boolean;
  onUploadAttachment?: (file: File, signal?: AbortSignal) => Promise<MessageAttachment>;
  onError: (msg: string | null) => void;
}

export function useComposerAttachments({
  sessionId,
  composerRef,
  isBlocked,
  onUploadAttachment,
  onError,
}: UseComposerAttachmentsParams) {
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const activeBlobUrlsRef = useRef<Map<string, string>>(new Map());
  const uploadControllersRef = useRef<Map<string, AbortController>>(new Map());
  const isMountedRef = useRef(true);

  const revokeUrl = useCallback((url: string | null | undefined) => {
    if (url?.startsWith("blob:") && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
    }
  }, []);

  const revokeAndAbortAll = useCallback(() => {
    for (const ctrl of uploadControllersRef.current.values()) ctrl.abort();
    uploadControllersRef.current.clear();
    for (const url of activeBlobUrlsRef.current.values()) revokeUrl(url);
    activeBlobUrlsRef.current.clear();
  }, [revokeUrl]);

  useEffect(() => {
    revokeAndAbortAll();
    setPendingAttachments((prev) => (prev.length === 0 ? prev : []));
  }, [sessionId, revokeAndAbortAll]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      revokeAndAbortAll();
    };
  }, [revokeAndAbortAll]);

  const handleAddFiles = useCallback(
    (incoming: File[]) => {
      if (!onUploadAttachment || isBlocked || incoming.length === 0) return;
      const room = Math.max(0, MAX_COMPOSER_ATTACHMENTS - pendingAttachments.length);
      if (room === 0) {
        onError(`You can attach up to ${MAX_COMPOSER_ATTACHMENTS} files per message.`);
        return;
      }

      const valid: { file: File; kind: "image" | "text" }[] = [];
      let rejectionMsg: string | null = null;
      for (const file of incoming) {
        const res = classifyAttachmentFile(file);
        if (res.ok) valid.push({ file, kind: res.kind });
        else if (!rejectionMsg) rejectionMsg = res.error;
      }

      const chosen = valid.slice(0, room);
      if (valid.length > room) {
        onError(`Only the first ${MAX_COMPOSER_ATTACHMENTS} attachments were kept.`);
      } else {
        onError(rejectionMsg);
      }
      if (chosen.length === 0) return;

      const batch = chosen.map(({ file, kind }) => {
        const localId = `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const previewUrl =
          kind === "image" && typeof URL.createObjectURL === "function"
            ? URL.createObjectURL(file)
            : null;
        if (previewUrl) activeBlobUrlsRef.current.set(localId, previewUrl);
        return {
          localId,
          file,
          pending: {
            localId,
            kind,
            filename: file.name || (kind === "image" ? "image.png" : "attachment.txt"),
            previewUrl,
            uploading: true,
          } satisfies PendingAttachment,
        };
      });
      setPendingAttachments((prev) => [...prev, ...batch.map((b) => b.pending)]);

      for (const { localId, file } of batch) {
        const ctrl = new AbortController();
        uploadControllersRef.current.set(localId, ctrl);
        void onUploadAttachment(file, ctrl.signal)
          .then((uploaded) => {
            if (!isMountedRef.current || ctrl.signal.aborted) return;
            setPendingAttachments((prev) =>
              prev.map((item) =>
                item.localId === localId ? { ...item, uploading: false, uploaded } : item,
              ),
            );
          })
          .catch((err) => {
            if (!isMountedRef.current || ctrl.signal.aborted) return;
            const msg = formatErrorMessage(err, "Failed to upload file.");
            setPendingAttachments((prev) =>
              prev.map((item) =>
                item.localId === localId ? { ...item, uploading: false, error: msg } : item,
              ),
            );
          })
          .finally(() => {
            if (uploadControllersRef.current.get(localId) === ctrl) {
              uploadControllersRef.current.delete(localId);
            }
          });
      }
    },
    [isBlocked, onError, onUploadAttachment, pendingAttachments.length],
  );

  const handleAddFilesRef = useRef(handleAddFiles);
  handleAddFilesRef.current = handleAddFiles;

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    const onPaste = (e: ClipboardEvent) => {
      const files: File[] = [];
      const clipFiles = e.clipboardData?.files;
      if (clipFiles && clipFiles.length > 0) {
        files.push(...Array.from(clipFiles));
      } else {
        const items = e.clipboardData?.items;
        if (items) {
          for (const item of Array.from(items)) {
            if (item.kind === "file") {
              const f = item.getAsFile();
              if (f) files.push(f);
            }
          }
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        handleAddFilesRef.current(files);
      }
    };
    el.addEventListener("paste", onPaste);
    return () => el.removeEventListener("paste", onPaste);
  }, [composerRef]);

  const handleRemoveAttachment = useCallback(
    (localId: string) => {
      uploadControllersRef.current.get(localId)?.abort();
      uploadControllersRef.current.delete(localId);
      const url = activeBlobUrlsRef.current.get(localId);
      if (url) {
        revokeUrl(url);
        activeBlobUrlsRef.current.delete(localId);
      }
      setPendingAttachments((prev) => prev.filter((item) => item.localId !== localId));
    },
    [revokeUrl],
  );

  const clearAttachments = useCallback(() => {
    revokeAndAbortAll();
    setPendingAttachments((prev) => (prev.length === 0 ? prev : []));
  }, [revokeAndAbortAll]);

  const readyAttachments = useMemo(
    () => pendingAttachments.filter((a) => !a.uploading && a.uploaded),
    [pendingAttachments],
  );
  const hasUploadingAttachment = pendingAttachments.some((a) => a.uploading);

  return {
    pendingAttachments,
    readyAttachments,
    hasUploadingAttachment,
    handleAddFiles,
    handleRemoveAttachment,
    clearAttachments,
  };
}
