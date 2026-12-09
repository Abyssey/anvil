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
export const LazyLlmSettingsPane = lazy(() =>
  import("./components/LlmSettingsPane").then((m) => ({ default: m.LlmSettingsPane })),
);
export type { LlmSettingsPaneProps } from "./components/LlmSettingsPane";
export const LazyMcpDialog = lazy(() =>
  import("./components/McpDialog").then((m) => ({ default: m.McpDialog })),
);
export type { McpDialogProps } from "./components/McpDialog";
export const LazyMcpSettingsPane = lazy(() =>
  import("./components/McpSettingsPane").then((m) => ({ default: m.McpSettingsPane })),
);
export type { McpSettingsPaneProps } from "./components/McpSettingsPane";
export const LazyUiQualitySettingsPane = lazy(() =>
  import("./components/UiQualitySettingsPane").then((m) => ({
    default: m.UiQualitySettingsPane,
  })),
);
export type { UiQualitySettingsPaneProps } from "./components/UiQualitySettingsPane";
export { mcpApi } from "./mcpApi";
export { useMcpStore, type McpStoreState } from "./mcpStore";
export type {
  McpScope,
  McpServerConfig,
  McpServerUpsertRequest,
  McpStateResponse,
  McpTestRequest,
  McpTestResult,
  McpToolInfo,
  McpTransport,
} from "./mcpTypes";
export { uiQualityApi } from "./uiQualityApi";
export { useUiQualityStore, type UiQualityStoreState } from "./uiQualityStore";
export type {
  UiQualityMode,
  UiQualityState,
  UiQualityUpdateRequest,
} from "./uiQualityTypes";
export { useAgentStore } from "./store";
export type { LlmPingResult, PromptPreviewResponse } from "./types";
