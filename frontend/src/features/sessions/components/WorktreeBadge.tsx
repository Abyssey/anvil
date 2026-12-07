import { Badge, HStack, IconButton, Tooltip } from "@astryxdesign/core";
import { ArrowDownOnSquareStackIcon } from "@heroicons/react/24/outline";
import { renderCompactIcon } from "@/shared/ui";

export interface WorktreeBadgeProps {
  branch: string;
  workspacePath: string;
  onMergeClick?: () => void;
  isDisabled?: boolean;
}

export function WorktreeBadge({
  branch,
  workspacePath,
  onMergeClick,
  isDisabled = false,
}: WorktreeBadgeProps) {
  return (
    <HStack gap={1} vAlign="center">
      <Tooltip
        content={`격리된 Git worktree (${workspacePath}). 변경 사항을 검토한 뒤 원본 브랜치로 병합할 수 있습니다.`}
        placement="below"
        hasHoverIndication={false}
      >
        <Badge variant="purple" label={branch} />
      </Tooltip>
      {onMergeClick && (
        <IconButton
          label="Merge worktree"
          tooltip="Worktree 변경 사항 커밋 및 원본 브랜치로 병합"
          variant="secondary"
          size="sm"
          icon={renderCompactIcon(ArrowDownOnSquareStackIcon)}
          isDisabled={isDisabled}
          onClick={onMergeClick}
        />
      )}
    </HStack>
  );
}
