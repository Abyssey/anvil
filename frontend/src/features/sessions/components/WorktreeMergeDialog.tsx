import { useCallback, useEffect, useState } from "react";
import {
  Badge,
  Banner,
  Button,
  CheckboxInput,
  CodeBlock,
  HStack,
  SegmentedControl,
  SegmentedControlItem,
  Spinner,
  StackItem,
  Text,
  TextInput,
  VStack,
} from "@astryxdesign/core";
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import { formatErrorMessage } from "@/shared/errors";
import { ModalFrame, renderCompactIcon } from "@/shared/ui";
import { sessionsApi } from "../api";
import type {
  WorktreeMergePreview,
  WorktreeMergeResponse,
  WorktreeMergeStrategy,
} from "../types";

export interface WorktreeMergeDialogProps {
  isOpen: boolean;
  sessionId: string;
  sessionTitle: string;
  onClose: () => void;
  onMerge: (params: {
    strategy: WorktreeMergeStrategy;
    commit_message: string;
    cleanup: boolean;
  }) => Promise<WorktreeMergeResponse>;
}

function formatPreviewSummary(preview: WorktreeMergePreview): string {
  const sections: string[] = [];
  if (preview.uncommitted_files.length > 0) {
    sections.push(
      `[Uncommitted files to auto-commit (${preview.uncommitted_files.length})]\n` +
        preview.uncommitted_files.map((f) => `  + ${f}`).join("\n"),
    );
  }
  if (preview.diff_stat.trim()) {
    sections.push(`[Diff stat vs ${preview.target_branch}]\n${preview.diff_stat.trim()}`);
  }
  return sections.join("\n\n");
}

export function WorktreeMergeDialog({
  isOpen,
  sessionId,
  sessionTitle,
  onClose,
  onMerge,
}: WorktreeMergeDialogProps) {
  const [preview, setPreview] = useState<WorktreeMergePreview | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isMerging, setIsMerging] = useState(false);
  const [strategy, setStrategy] = useState<WorktreeMergeStrategy>("squash");
  const [commitMessage, setCommitMessage] = useState("");
  const [cleanup, setCleanup] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadPreview = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const next = await sessionsApi.previewWorktreeMerge(sessionId);
      setPreview(next);
      setCommitMessage((prev) => (prev.trim() ? prev : next.suggested_commit_message));
    } catch (err) {
      setPreview(null);
      setError(formatErrorMessage(err, "Failed to inspect worktree merge status"));
    } finally {
      setIsLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    if (!isOpen) return;
    setStrategy("squash");
    setCleanup(true);
    setCommitMessage("");
    setError(null);
    void loadPreview();
  }, [isOpen, loadPreview]);

  const handleClose = () => {
    if (!isMerging) onClose();
  };

  const handleSubmit = async () => {
    if (!preview || !preview.can_merge || isMerging) return;
    setIsMerging(true);
    setError(null);
    try {
      await onMerge({
        strategy,
        commit_message: commitMessage.trim() || preview.suggested_commit_message,
        cleanup,
      });
      onClose();
    } catch (err) {
      setError(formatErrorMessage(err, "Failed to merge worktree"));
      void loadPreview();
    } finally {
      setIsMerging(false);
    }
  };

  const summaryCode = preview ? formatPreviewSummary(preview) : "";
  const canSubmit = Boolean(preview?.can_merge && !isLoading && !isMerging && commitMessage.trim());

  return (
    <ModalFrame
      isOpen={isOpen}
      onClose={handleClose}
      purpose="form"
      width={560}
      title="Merge Worktree"
      subtitle={`Commit and merge isolated changes for "${sessionTitle}"`}
      footer={
        <HStack hAlign="between" vAlign="center" width="100%">
          <Button
            label="Refresh"
            variant="ghost"
            size="sm"
            icon={renderCompactIcon(ArrowPathIcon)}
            isDisabled={isLoading || isMerging}
            onClick={() => void loadPreview()}
          />
          <HStack gap={2} vAlign="center">
            <Button label="Cancel" variant="secondary" isDisabled={isMerging} onClick={handleClose} />
            <Button
              label={strategy === "squash" ? "Squash & Merge" : "Merge Branch"}
              variant="primary"
              isDisabled={!canSubmit}
              isLoading={isMerging}
              onClick={() => void handleSubmit()}
            />
          </HStack>
        </HStack>
      }
    >
      <VStack gap={3} width="100%">
        {isLoading && !preview && (
          <HStack gap={2} vAlign="center" padding={4} hAlign="center" width="100%">
            <Spinner size="sm" shade="subtle" />
            <Text type="body" size="sm" color="secondary">
              Checking branch status and 3-way merge conflicts...
            </Text>
          </HStack>
        )}

        {preview && (
          <>
            <HStack gap={2} vAlign="center" wrap="wrap" width="100%">
              <Badge variant="purple" label={preview.branch} />
              <Text type="body" size="sm" color="secondary">
                →
              </Text>
              <Badge variant="neutral" label={preview.target_branch || "detached HEAD"} />
              {preview.uncommitted_files.length > 0 && (
                <Badge
                  variant="warning"
                  label={`${preview.uncommitted_files.length} uncommitted`}
                />
              )}
              {preview.ahead_commits > 0 && (
                <Badge variant="info" label={`${preview.ahead_commits} ahead`} />
              )}
              {preview.behind_commits > 0 && (
                <Badge variant="neutral" label={`${preview.behind_commits} behind`} />
              )}
            </HStack>

            {(!preview.target_branch || preview.target_branch === "HEAD") && (
              <Banner
                status="error"
                collapsible={false}
                title="원본 저장소가 detached HEAD 상태입니다"
                description="원본 저장소에서 병합할 대상 브랜치를 체크아웃한 뒤 다시 시도하세요."
              />
            )}

            {preview.target_dirty && (
              <Banner
                status="warning"
                collapsible={false}
                title="원본 워크스페이스에 커밋되지 않은 변경 사항이 있습니다"
                description={`"${preview.target_path}"의 변경 사항을 먼저 커밋하거나 stash한 뒤 Refresh를 누르세요.`}
              />
            )}

            {preview.has_conflicts && (
              <Banner
                status="error"
                collapsible={false}
                title="병합 충돌이 감지되었습니다"
                description={
                  preview.conflict_files.length > 0
                    ? `충돌 파일: ${preview.conflict_files.join(", ")}`
                    : "원본 브랜치와 자동 병합할 수 없습니다."
                }
              />
            )}

            {preview.uncommitted_files.length === 0 && preview.ahead_commits === 0 && (
              <Banner
                status="info"
                collapsible={false}
                title="병합할 변경 사항이 없습니다"
                description="Worktree에 새 커밋이나 수정된 파일이 없습니다."
              />
            )}

            {summaryCode && (
              <CodeBlock
                title="Changes preview"
                code={summaryCode}
                language="plaintext"
                size="sm"
                width="100%"
                maxHeight={180}
                hasCopyButton={false}
              />
            )}

            <HStack hAlign="between" vAlign="center" gap={2} width="100%">
              <StackItem size="static">
                <Text type="label" size="sm" weight="medium">
                  Merge strategy
                </Text>
              </StackItem>
              <StackItem size="static">
                <SegmentedControl
                  label="Merge strategy"
                  size="sm"
                  value={strategy}
                  onChange={(v) => setStrategy(v as WorktreeMergeStrategy)}
                  isDisabled={isMerging}
                >
                  <SegmentedControlItem value="squash" label="Squash Merge" />
                  <SegmentedControlItem value="merge" label="Merge Commit" />
                </SegmentedControl>
              </StackItem>
            </HStack>

            <TextInput
              label="Commit message"
              width="100%"
              value={commitMessage}
              onChange={setCommitMessage}
              placeholder="Merge worktree changes"
              description={
                preview.uncommitted_files.length > 0
                  ? "미커밋 파일이 먼저 worktree에 자동 커밋된 뒤 원본 브랜치로 병합됩니다."
                  : "원본 브랜치에 기록될 병합 커밋 메시지입니다."
              }
              isDisabled={isMerging}
              isRequired
            />

            <CheckboxInput
              label="병합 후 worktree 및 임시 브랜치 정리하고 원본 워크스페이스로 복귀"
              description={`완료 후 "${preview.branch}" 브랜치와 worktree 디렉터리를 제거합니다.`}
              value={cleanup}
              onChange={setCleanup}
              isDisabled={isMerging}
            />
          </>
        )}

        {error && <Banner status="error" collapsible={false} title={error} />}
      </VStack>
    </ModalFrame>
  );
}
