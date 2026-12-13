import { Banner, Button, HStack, Text, VStack } from "@astryxdesign/core";
import { ModalFrame } from "@/shared/ui";
import type { PendingWorktreeDelete, WorktreeDeleteChoice } from "../types";

export interface WorktreeDeleteDialogProps {
  pending: PendingWorktreeDelete | null;
  isBusy: boolean;
  onClose: () => void;
  onConfirmChoice: (choice: WorktreeDeleteChoice) => Promise<void>;
}

export function WorktreeDeleteDialog({
  pending,
  isBusy,
  onClose,
  onConfirmChoice,
}: WorktreeDeleteDialogProps) {
  const handleClose = () => {
    if (!isBusy) onClose();
  };

  return (
    <ModalFrame
      isOpen={pending !== null}
      onClose={handleClose}
      purpose="form"
      width={460}
      title={pending ? `Keep or remove worktree "${pending.branch}"?` : "Worktree cleanup"}
      footer={
        <HStack hAlign="end" gap={2} width="100%" wrap="wrap">
          <Button label="Cancel" variant="secondary" isDisabled={isBusy} onClick={handleClose} />
          <Button
            label="Keep worktree"
            variant="secondary"
            isDisabled={isBusy}
            onClick={() => void onConfirmChoice("keep")}
          />
          <Button
            label="Remove worktree"
            variant="destructive"
            isLoading={isBusy}
            onClick={() => void onConfirmChoice("remove")}
          />
        </HStack>
      }
    >
      {pending && (
        <VStack gap={3} width="100%">
          <Text type="body" size="sm" color="secondary">
            {`Session "${pending.sessionTitle}" still has ${pending.changedFiles} changed ${pending.changedFiles === 1 ? "file" : "files"} and ${pending.ahead} unmerged ${pending.ahead === 1 ? "commit" : "commits"} in its worktree.`}
          </Text>
          <Banner
            status="warning"
            collapsible={false}
            title="Keep or remove worktree?"
            description={`Keeping the worktree preserves "${pending.worktreePath}" and branch "${pending.branch}" on disk. Removing permanently deletes both.`}
          />
        </VStack>
      )}
    </ModalFrame>
  );
}
