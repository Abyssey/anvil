import { Button, VStack } from "@astryxdesign/core";
import { PlanReviewBanner } from "@/features/agent";
import type { PendingInterrupt, SessionNotice, WorkspaceKind } from "../types";
import { Composer, type ComposerProps } from "./Composer";
import { SessionNoticeBanner } from "./SessionNoticeBanner";
import { ShellApprovalCard } from "./ShellApprovalCard";
import { WorkspaceModePicker } from "./WorkspaceModePicker";

export interface SessionApprovalBannersProps {
  pendingInterrupt: PendingInterrupt | null | undefined;
  isArtifactsDrawerOpen: boolean;
  isStreaming: boolean;
  workspacePath: string;
  onResumeInterrupt: (decision: "approve" | "deny") => Promise<void>;
  onOpenPlanArtifact: () => void;
}

export function SessionApprovalBanners({
  pendingInterrupt,
  isArtifactsDrawerOpen,
  isStreaming,
  workspacePath,
  onResumeInterrupt,
  onOpenPlanArtifact,
}: SessionApprovalBannersProps) {
  return (
    <>
      {pendingInterrupt?.kind === "plan_review" && !isArtifactsDrawerOpen && (
        <PlanReviewBanner
          description={
            pendingInterrupt.summary ??
            "구현 계획서를 검토한 뒤 Proceed 또는 취소(Cancel)를 선택해주세요."
          }
          isBusy={isStreaming}
          onCancel={() => void onResumeInterrupt("deny")}
          onApprove={() => void onResumeInterrupt("approve")}
          startAction={
            <Button label="Open Plan" variant="secondary" size="sm" onClick={onOpenPlanArtifact} />
          }
        />
      )}
      <ShellApprovalCard workspacePath={workspacePath} onResumeInterrupt={onResumeInterrupt} />
    </>
  );
}

export interface SessionComposerDockProps {
  composerProps: ComposerProps;
  sessionNotice?: SessionNotice | null;
  onDismissNotice?: () => void;
  workspaceKind?: WorkspaceKind;
  showWorkspaceModePicker?: boolean;
  isSwitchingWorkspaceMode?: boolean;
  onSetWorkspaceMode?: (kind: WorkspaceKind) => Promise<void>;
}

export function SessionComposerDock({
  composerProps,
  sessionNotice = null,
  onDismissNotice,
  workspaceKind = "local",
  showWorkspaceModePicker = false,
  isSwitchingWorkspaceMode = false,
  onSetWorkspaceMode,
}: SessionComposerDockProps) {
  return (
    <VStack gap={2} width="100%">
      <SessionNoticeBanner notice={sessionNotice} onDismiss={onDismissNotice} />
      {showWorkspaceModePicker && onSetWorkspaceMode && (
        <WorkspaceModePicker
          value={workspaceKind}
          isBusy={isSwitchingWorkspaceMode}
          onChange={(next) => void onSetWorkspaceMode(next)}
        />
      )}
      <Composer {...composerProps} />
    </VStack>
  );
}
