import { useState } from "react";
import {
  Badge,
  Banner,
  FileInput,
  HStack,
  Lightbox,
  Text,
  Thumbnail,
  Token,
  VStack,
} from "@astryxdesign/core";
import { DocumentTextIcon } from "@heroicons/react/24/outline";
import { ModalFrame, renderCompactIcon } from "@/shared/ui";
import type { PendingAttachment } from "../types";

export const MAX_COMPOSER_ATTACHMENTS = 4;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_BYTES = 512 * 1024;

const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp"] as const;
const TEXT_EXTENSIONS = [
  ".txt", ".md", ".markdown", ".json", ".jsonl", ".yaml", ".yml", ".toml",
  ".csv", ".tsv", ".log", ".xml", ".html", ".css", ".scss",
  ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx",
  ".py", ".rs", ".go", ".java", ".kt", ".c", ".cc", ".cpp", ".h", ".hpp",
  ".sh", ".bash", ".zsh", ".sql", ".graphql", ".ini", ".cfg", ".conf",
] as const;
const SPECIAL_TEXT_FILENAMES = new Set(["dockerfile", "makefile"]);

export const ACCEPTED_ATTACHMENT_EXTENSIONS = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  ...IMAGE_EXTENSIONS,
  ...TEXT_EXTENSIONS,
].join(",");

export function classifyAttachmentFile(
  file: File,
): { ok: true; kind: "image" | "text" } | { ok: false; error: string } {
  const lower = file.name.toLowerCase();
  const isImage =
    file.type.startsWith("image/") || IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext));
  if (isImage) {
    if (file.size > MAX_IMAGE_BYTES) {
      return { ok: false, error: `${file.name || "Image"}: images cannot exceed 8 MB.` };
    }
    return { ok: true, kind: "image" };
  }
  const base = lower.split("/").pop() ?? lower;
  const isText =
    TEXT_EXTENSIONS.some((ext) => lower.endsWith(ext)) ||
    SPECIAL_TEXT_FILENAMES.has(base) ||
    file.type.startsWith("text/") ||
    file.type === "application/json";
  if (isText) {
    if (file.size > MAX_TEXT_BYTES) {
      return { ok: false, error: `${file.name}: text files cannot exceed 512 KB.` };
    }
    return { ok: true, kind: "text" };
  }
  return {
    ok: false,
    error: `${file.name || "File"}: only images (PNG/JPEG/WEBP/GIF) or text/code files are supported.`,
  };
}

export interface ComposerUploadDialogProps {
  isOpen: boolean;
  count: number;
  isDisabled: boolean;
  onClose: () => void;
  onSelectFiles: (files: File[]) => void;
}

export function ComposerUploadDialog({
  isOpen,
  count,
  isDisabled,
  onClose,
  onSelectFiles,
}: ComposerUploadDialogProps) {
  const atLimit = count >= MAX_COMPOSER_ATTACHMENTS;

  return (
    <ModalFrame
      isOpen={isOpen}
      onClose={onClose}
      width={440}
      title="Upload photos & files"
    >
      <VStack gap={3} width="100%">
        <HStack hAlign="between" vAlign="center" width="100%">
          <Text type="supporting" color="secondary">
            Attach images (up to 8 MB) and code, docs, or logs (up to 512 KB)
          </Text>
          <Badge label={`${count}/${MAX_COMPOSER_ATTACHMENTS}`} variant="neutral" />
        </HStack>
        <FileInput
          mode="dropzone"
          label="Images or text files to attach"
          accept={ACCEPTED_ATTACHMENT_EXTENSIONS}
          isMultiple
          maxFiles={Math.max(1, MAX_COMPOSER_ATTACHMENTS - count)}
          maxSize={MAX_IMAGE_BYTES}
          width="100%"
          value={null}
          isDisabled={isDisabled || atLimit}
          disabledMessage={atLimit ? `Up to ${MAX_COMPOSER_ATTACHMENTS} attachments per message.` : undefined}
          placeholder="Drag files here or click to browse (Ctrl+V paste supported)"
          onChange={(next) => {
            const list = Array.isArray(next) ? next : next ? [next] : [];
            if (list.length > 0) {
              onSelectFiles(list);
              onClose();
            }
          }}
        />
      </VStack>
    </ModalFrame>
  );
}

export interface ComposerDrawerAttachmentsProps {
  isPlanArmed: boolean;
  onDisarmPlan: () => void;
  attachments: readonly PendingAttachment[];
  onRemoveAttachment: (localId: string) => void;
}

export function ComposerDrawerAttachments({
  isPlanArmed,
  onDisarmPlan,
  attachments,
  onRemoveAttachment,
}: ComposerDrawerAttachmentsProps) {
  if (!isPlanArmed && attachments.length === 0) return null;
  return (
    <VStack gap={1.5} width="100%">
      {isPlanArmed && (
        <HStack gap={1} vAlign="center" width="100%">
          <Token
            size="sm"
            color="blue"
            label="Plan · Review plan before execution"
            onRemove={onDisarmPlan}
          />
        </HStack>
      )}
      {attachments.length > 0 && (
        <ComposerAttachmentPreview attachments={attachments} onRemove={onRemoveAttachment} />
      )}
    </VStack>
  );
}

export interface ComposerAttachmentPreviewProps {
  attachments: readonly PendingAttachment[];
  onRemove: (localId: string) => void;
}

export function ComposerAttachmentPreview({
  attachments,
  onRemove,
}: ComposerAttachmentPreviewProps) {
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  if (attachments.length === 0) return null;

  const firstError = attachments.find((a) => a.error)?.error;
  const imageItems = attachments.filter((a) => a.kind === "image");
  const textItems = attachments.filter((a) => a.kind === "text");
  const media = imageItems.map((a) => ({
    src: a.uploaded?.url ?? a.previewUrl ?? "",
    alt: a.filename,
    type: "image" as const,
  }));

  return (
    <>
      <VStack gap={1.5} width="100%">
        {imageItems.length > 0 && (
          <HStack gap={2} vAlign="center" wrap="wrap" width="100%">
            {imageItems.map((att, idx) => (
              <Thumbnail
                key={att.localId}
                src={att.previewUrl ?? ""}
                alt={att.filename}
                label={att.filename}
                isLoading={att.uploading}
                onClick={() => setLightboxIdx(idx)}
                onRemove={() => onRemove(att.localId)}
              />
            ))}
          </HStack>
        )}
        {textItems.length > 0 && (
          <HStack gap={1.5} vAlign="center" wrap="wrap" width="100%">
            {textItems.map((att) => (
              <Token
                key={att.localId}
                size="sm"
                color={att.error ? "red" : "default"}
                icon={renderCompactIcon(DocumentTextIcon)}
                label={att.uploading ? `${att.filename} (uploading...)` : att.filename}
                onRemove={() => onRemove(att.localId)}
              />
            ))}
          </HStack>
        )}
        {firstError && (
          <Banner status="error" collapsible={false} title="Attachment error" description={firstError} />
        )}
      </VStack>
      {media.length > 0 && (
        <Lightbox
          isOpen={lightboxIdx !== null}
          onOpenChange={(open) => {
            if (!open) setLightboxIdx(null);
          }}
          media={media}
          index={lightboxIdx ?? 0}
          onIndexChange={setLightboxIdx}
          hasZoom
        />
      )}
    </>
  );
}
