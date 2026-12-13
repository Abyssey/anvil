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
        content={`Isolated Git worktree (${workspacePath}). Review changes before merging back into the target branch.`}
        placement="below"
        hasHoverIndication={false}
      >
        <Badge variant="purple" label={branch} />
      </Tooltip>
      {onMergeClick && (
        <IconButton
          label="Merge worktree"
          tooltip="Commit worktree changes and merge into target branch"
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
