import { useEffect, useState } from "react";
import { Banner, Button, HStack, TextInput, VStack } from "@astryxdesign/core";
import { formatErrorMessage } from "@/shared/errors";
import { ModalFrame } from "./ModalFrame";

export interface RenameDialogProps {
  isOpen: boolean;
  title: string;
  label: string;
  initialValue: string;
  maxLength?: number;
  helperText?: string;
  onClose: () => void;
  onSubmit: (nextValue: string) => Promise<void>;
}

export function RenameDialog({
  isOpen,
  title,
  label,
  initialValue,
  maxLength = 120,
  helperText,
  onClose,
  onSubmit,
}: RenameDialogProps) {
  const [draft, setDraft] = useState(initialValue);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setDraft(initialValue);
      setError(null);
      setIsSaving(false);
    }
  }, [isOpen, initialValue]);

  const trimmed = draft.trim();
  const isTooLong = trimmed.length > maxLength;
  const validationError = !trimmed
    ? "Name cannot be empty."
    : isTooLong
      ? `Must be ${maxLength} characters or fewer.`
      : null;
  const isUnchanged = trimmed === initialValue.trim();

  const handleSave = async () => {
    if (isSaving || validationError) return;
    if (isUnchanged) {
      onClose();
      return;
    }
    setIsSaving(true);
    setError(null);
    try {
      await onSubmit(trimmed);
      onClose();
    } catch (err) {
      setError(formatErrorMessage(err, "Failed to rename"));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <ModalFrame
      isOpen={isOpen}
      onClose={() => {
        if (!isSaving) onClose();
      }}
      width={420}
      title={title}
      footer={
        <HStack hAlign="end" vAlign="center" gap={2} width="100%">
          <Button label="Cancel" variant="secondary" isDisabled={isSaving} onClick={onClose} />
          <Button
            label="Save"
            variant="primary"
            isLoading={isSaving}
            isDisabled={Boolean(validationError) || isSaving}
            onClick={() => void handleSave()}
          />
        </HStack>
      }
    >
      <VStack gap={3} width="100%">
        {error && <Banner status="error" title={error} />}
        <TextInput
          label={label}
          description={helperText}
          width="100%"
          value={draft}
          onChange={setDraft}
          onEnter={() => void handleSave()}
          hasAutoFocus
          hasClear
          isRequired
          isDisabled={isSaving}
          status={isTooLong ? { type: "error", message: validationError ?? undefined } : undefined}
        />
      </VStack>
    </ModalFrame>
  );
}
