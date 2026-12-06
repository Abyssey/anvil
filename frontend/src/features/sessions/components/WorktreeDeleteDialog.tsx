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
            {`세션 "${pending.sessionTitle}"의 worktree에 변경 파일 ${pending.changedFiles}개 · 커밋 ${pending.ahead}개가 남아 있습니다.`}
          </Text>
          <Banner
            status="warning"
            collapsible={false}
            title="병합 여부 확인"
            description={`Keep worktree를 선택하면 "${pending.worktreePath}" 폴더와 "${pending.branch}" 브랜치를 디스크에 남깁니다. Remove worktree는 둘 다 영구 삭제합니다.`}
          />
        </VStack>
      )}
    </ModalFrame>
  );
}
