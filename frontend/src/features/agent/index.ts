import { lazy } from "react";

export { agentApi } from "./api";
export { artifactsApi } from "./artifactsApi";
export { useArtifactsStore, type ArtifactsStoreState } from "./artifactsStore";
export {
  EMPTY_ARTIFACTS,
  type ArtifactBundle,
  type ArtifactDoc,
  type ArtifactKind,
  type ArtifactVersion,
  type FileHunks,
  type WalkthroughChunk,
  type WalkthroughPlan,
} from "./artifactTypes";
export const LazyArtifactDrawer = lazy(() =>
  import("./components/ArtifactDrawer").then((m) => ({ default: m.ArtifactDrawer })),
);
export type { ArtifactDrawerProps } from "./components/ArtifactDrawer";
export { PlanReviewBanner, type PlanReviewBannerProps } from "./components/PlanReviewBanner";
export const LazySettingsDialog = lazy(() =>
  import("./components/SettingsDialog").then((m) => ({ default: m.SettingsDialog })),
);
export type { SettingsDialogProps } from "./components/SettingsDialog";
export { useAgentStore } from "./store";
export type { LlmPingResult, PromptPreviewResponse } from "./types";
