import { Button, VStack } from "@astryxdesign/core";
import { PlanReviewBanner } from "@/features/agent";
import type { PendingInterrupt, SessionNotice } from "../types";
import { BtwSideCard } from "./BtwSideCard";
import { Composer, type ComposerProps } from "./Composer";
import { LiveTodoBar } from "./LiveTodoBar";
import { SessionNoticeBanner } from "./SessionNoticeBanner";
import { ShellApprovalCard } from "./ShellApprovalCard";

export interface SessionApprovalBannersProps {
  pendingInterrupt: PendingInterrupt | null | undefined;
  isArtifactsDrawerOpen: boolean;
  isStreaming: boolean;
  workspacePath: string;
  onResumeInterrupt: (decision: "approve" | "approve_session" | "deny") => Promise<void>;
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
            "Review the implementation plan, then click Proceed or Cancel."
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
  showLiveTodos?: boolean;
  onDismissNotice?: () => void;
  onStopBtw?: (sessionId: string) => void;
  onDismissBtw?: (sessionId: string) => void;
}

export function SessionComposerDock({
  composerProps,
  sessionNotice = null,
  showLiveTodos = true,
  onDismissNotice,
  onStopBtw = () => {},
  onDismissBtw = () => {},
}: SessionComposerDockProps) {
  return (
    <VStack gap={2} width="100%">
      <SessionNoticeBanner notice={sessionNotice} onDismiss={onDismissNotice} />
      {showLiveTodos && <LiveTodoBar />}
      <BtwSideCard onStopBtw={onStopBtw} onDismissBtw={onDismissBtw} />
      <Composer {...composerProps} />
    </VStack>
  );
}
