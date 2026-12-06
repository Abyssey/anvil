import { Badge, Tooltip } from "@astryxdesign/core";

export interface WorktreeBadgeProps {
  branch: string;
  workspacePath: string;
}

export function WorktreeBadge({ branch, workspacePath }: WorktreeBadgeProps) {
  return (
    <Tooltip
      content={`격리된 Git worktree (${workspacePath}). 변경 사항은 원본 브랜치로 자동 병합되지 않으므로 완료 후 직접 병합하세요.`}
      placement="below"
      hasHoverIndication={false}
    >
      <Badge variant="purple" label={branch} />
    </Tooltip>
  );
}
