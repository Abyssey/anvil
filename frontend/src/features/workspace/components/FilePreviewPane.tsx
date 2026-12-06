import { useEffect, useState } from "react";
import {
  Banner,
  Button,
  CodeBlock,
  HStack,
  IconButton,
  StackItem,
  Text,
  TextArea,
  VStack,
} from "@astryxdesign/core";
import {
  ArrowDownTrayIcon,
  ArrowLeftIcon,
  ArrowsRightLeftIcon,
  PencilSquareIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
import { inferCodeLanguage } from "@/shared/codeLanguage";
import { formatErrorMessage } from "@/shared/errors";
import { renderCompactIcon } from "@/shared/ui";
import type { FilePreview } from "../types";

export interface FilePreviewPaneProps {
  preview: FilePreview;
  initialEditing?: boolean;
  onBack: () => void;
  onSaveContent: (relPath: string, content: string) => Promise<void>;
  onDownload: (relPath: string) => void;
  onRequestMove: (relPath: string) => void;
  onRequestDelete: (relPath: string) => void;
}

export function FilePreviewPane({
  preview,
  initialEditing = false,
  onBack,
  onSaveContent,
  onDownload,
  onRequestMove,
  onRequestDelete,
}: FilePreviewPaneProps) {
  const [isEditing, setIsEditing] = useState(initialEditing);
  const [draft, setDraft] = useState(preview.content);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(preview.content);
    setError(null);
    setIsEditing(initialEditing && !preview.is_binary && !preview.truncated);
  }, [preview.path, preview.content, preview.is_binary, preview.truncated, initialEditing]);

  const canEdit = !preview.is_binary && !preview.truncated;
  const editDisabledMsg = preview.is_binary
    ? "Binary files cannot be edited here"
    : preview.truncated
      ? "Truncated large files cannot be edited inline"
      : undefined;

  const handleSave = async () => {
    if (isSaving) return;
    setIsSaving(true);
    setError(null);
    try {
      await onSaveContent(preview.path, draft);
      setIsEditing(false);
    } catch (err) {
      setError(formatErrorMessage(err, "Failed to save file"));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <VStack gap={3} padding={3}>
      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
        <StackItem size="static">
          <Button
            label="Back to Files"
            size="sm"
            variant="ghost"
            icon={renderCompactIcon(ArrowLeftIcon)}
            onClick={onBack}
          />
        </StackItem>
        <StackItem size="fill">
          <Text type="supporting" color="secondary" maxLines={1}>
            {preview.path}
          </Text>
        </StackItem>
        <StackItem size="static">
          <HStack gap={1} vAlign="center">
            {!isEditing && (
              <IconButton
                label="Edit file"
                tooltip={editDisabledMsg ?? "Edit file"}
                variant="ghost"
                size="sm"
                icon={renderCompactIcon(PencilSquareIcon)}
                isDisabled={!canEdit}
                onClick={() => {
                  setDraft(preview.content);
                  setIsEditing(true);
                }}
              />
            )}
            <IconButton
              label="Rename / Move file"
              tooltip="Rename / Move"
              variant="ghost"
              size="sm"
              icon={renderCompactIcon(ArrowsRightLeftIcon)}
              onClick={() => onRequestMove(preview.path)}
            />
            <IconButton
              label="Download file"
              tooltip="Download"
              variant="ghost"
              size="sm"
              icon={renderCompactIcon(ArrowDownTrayIcon)}
              onClick={() => onDownload(preview.path)}
            />
            <IconButton
              label="Delete file"
              tooltip="Delete"
              variant="ghost"
              size="sm"
              icon={renderCompactIcon(TrashIcon)}
              onClick={() => onRequestDelete(preview.path)}
            />
          </HStack>
        </StackItem>
      </HStack>

      {error && <Banner status="error" title={error} />}

      {isEditing ? (
        <VStack gap={2} width="100%">
          <TextArea
            label={`Edit ${preview.path}`}
            isLabelHidden
            rows={20}
            width="100%"
            hasSpellCheck={false}
            value={draft}
            onChange={setDraft}
          />
          <HStack hAlign="end" gap={2} width="100%">
            <Button
              label="Cancel"
              variant="ghost"
              size="sm"
              isDisabled={isSaving}
              onClick={() => {
                setDraft(preview.content);
                setIsEditing(false);
                setError(null);
              }}
            />
            <Button
              label="Save File"
              variant="primary"
              size="sm"
              isLoading={isSaving}
              onClick={() => void handleSave()}
            />
          </HStack>
        </VStack>
      ) : (
        <CodeBlock
          title={preview.path}
          code={preview.is_binary ? "[Binary file omitted]" : preview.content}
          language={preview.is_binary ? "plaintext" : inferCodeLanguage(preview.path)}
          hasLineNumbers
          maxHeight={640}
          width="100%"
        />
      )}
    </VStack>
  );
}
