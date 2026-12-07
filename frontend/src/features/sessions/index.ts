import { lazy } from "react";

export { sessionsApi } from "./api";
export { exportSessionAsMarkdown, formatSessionMarkdown } from "./exportMarkdown";
export { Composer, type ComposerProps } from "./components/Composer";
export { MessageStream, type MessageStreamProps } from "./components/MessageStream";
export {
  SessionApprovalBanners,
  SessionComposerDock,
  type SessionApprovalBannersProps,
  type SessionComposerDockProps,
} from "./components/SessionInteractionFooter";
export { WorktreeBadge, type WorktreeBadgeProps } from "./components/WorktreeBadge";
export { WorktreeDeleteDialog, type WorktreeDeleteDialogProps } from "./components/WorktreeDeleteDialog";
export const LazyWorktreeMergeDialog = lazy(() =>
  import("./components/WorktreeMergeDialog").then((m) => ({ default: m.WorktreeMergeDialog })),
);
export type { WorktreeMergeDialogProps } from "./components/WorktreeMergeDialog";
export { useSessionsStore } from "./store";
export {
  formatOptimisticQaSummary,
  makeLocalUserMessage,
  makeQueuedPrompt,
  mergeFinalSessionMessages,
  mergeMessagePage,
  parseLeadingSkillMentions,
} from "./streamReducer";
export type {
  ChatMessage,
  CompactionMetadata,
  CompactSessionResponse,
  MessagePageResponse,
  ModelStepMetric,
  PendingInterrupt,
  PendingWorktreeDelete,
  QuestionAnswer,
  QuestionOption,
  QueuedPrompt,
  ResumeDecision,
  RevertSessionResponse,
  RunMode,
  Session,
  SessionDetail,
  SessionNotice,
  SessionStatus,
  SessionStreamEntry,
  SteerSessionResponse,
  StreamEvent,
  StreamingAssistantDraft,
  ToolCallRecord,
  TurnTrace,
  UserQuestionItem,
  VerificationStamp,
  WorkspaceKind,
  WorktreeDeleteChoice,
  WorktreeMergePreview,
  WorktreeMergeResponse,
  WorktreeMergeStrategy,
} from "./types";
