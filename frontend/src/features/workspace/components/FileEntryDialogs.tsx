import { useEffect, useState } from "react";
import { Banner, Button, HStack, TextInput, VStack } from "@astryxdesign/core";
import { formatErrorMessage } from "@/shared/errors";
import { ConfirmAlert, ModalFrame } from "@/shared/ui";

export type CreateTarget = { kind: "file" | "folder"; prefix: string } | null;
export type MoveTarget = { path: string; isDir: boolean } | null;
export type DeleteTarget = { path: string; isDir: boolean } | null;

export function CreateEntryDialog({
  target,
  onClose,
  onSubmit,
}: {
  target: CreateTarget;
  onClose: () => void;
  onSubmit: (kind: "file" | "folder", relPath: string) => Promise<void>;
}) {
  const [relPath, setRelPath] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (target) {
      setRelPath(target.prefix ? `${target.prefix.replace(/\/+$/, "")}/` : "");
      setError(null);
      setIsBusy(false);
    }
  }, [target]);

  const handleConfirm = async () => {
    const clean = relPath.trim().replace(/^\/+/, "");
    if (!target || !clean || isBusy) return;
    setIsBusy(true);
    setError(null);
    try {
      await onSubmit(target.kind, clean);
      onClose();
    } catch (err) {
      setError(formatErrorMessage(err, `Failed to create ${target.kind}`));
    } finally {
      setIsBusy(false);
    }
  };

  const title = target?.kind === "folder" ? "New Folder" : "New File";

  return (
    <ModalFrame
      isOpen={target !== null}
      onClose={() => { if (!isBusy) onClose(); }}
      width={460}
      title={title}
      footer={
        <HStack hAlign="end" gap={2} width="100%">
          <Button label="Cancel" variant="ghost" isDisabled={isBusy} onClick={onClose} />
          <Button
            label="Create"
            variant="primary"
            isLoading={isBusy}
            isDisabled={!relPath.trim()}
            onClick={() => void handleConfirm()}
          />
        </HStack>
      }
    >
      <VStack gap={3}>
        {error && <Banner status="error" title={error} />}
        <TextInput
          label="Relative workspace path"
          width="100%"
          hasAutoFocus
          value={relPath}
          onChange={setRelPath}
          onEnter={() => void handleConfirm()}
          placeholder={target?.kind === "folder" ? "e.g. src/utils" : "e.g. docs/notes.md"}
        />
      </VStack>
    </ModalFrame>
  );
}

export function MoveEntryDialog({
  target,
  onClose,
  onSubmit,
}: {
  target: MoveTarget;
  onClose: () => void;
  onSubmit: (srcPath: string, dstPath: string) => Promise<void>;
}) {
  const [dstPath, setDstPath] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (target) {
      setDstPath(target.path);
      setError(null);
      setIsBusy(false);
    }
  }, [target]);

  const handleConfirm = async () => {
    const clean = dstPath.trim().replace(/^\/+/, "");
    if (!target || !clean || clean === target.path || isBusy) return;
    setIsBusy(true);
    setError(null);
    try {
      await onSubmit(target.path, clean);
      onClose();
    } catch (err) {
      setError(formatErrorMessage(err, "Failed to rename or move entry"));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <ModalFrame
      isOpen={target !== null}
      onClose={() => { if (!isBusy) onClose(); }}
      width={480}
      title={target?.isDir ? "Rename / Move Folder" : "Rename / Move File"}
      subtitle={target?.path}
      footer={
        <HStack hAlign="end" gap={2} width="100%">
          <Button label="Cancel" variant="ghost" isDisabled={isBusy} onClick={onClose} />
          <Button
            label="Save Path"
            variant="primary"
            isLoading={isBusy}
            isDisabled={!dstPath.trim() || dstPath.trim() === target?.path}
            onClick={() => void handleConfirm()}
          />
        </HStack>
      }
    >
      <VStack gap={3}>
        {error && <Banner status="error" title={error} />}
        <TextInput
          label="Destination path"
          width="100%"
          hasAutoFocus
          value={dstPath}
          onChange={setDstPath}
          onEnter={() => void handleConfirm()}
          placeholder="src/new-name.ts"
        />
      </VStack>
    </ModalFrame>
  );
}

export function DeleteEntryConfirm({
  target,
  isBusy,
  onCancel,
  onConfirm,
}: {
  target: DeleteTarget;
  isBusy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmAlert
      isOpen={target !== null}
      isBusy={isBusy}
      title={`Delete ${target?.isDir ? "folder" : "file"} "${target?.path ?? ""}"?`}
      description={
        target?.isDir
          ? `This permanently deletes the folder "${target.path}" and all nested files inside the workspace.`
          : `This permanently deletes "${target?.path ?? ""}" from the workspace.`
      }
      actionLabel="Delete"
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}
