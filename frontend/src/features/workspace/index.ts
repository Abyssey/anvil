import { lazy } from "react";

export { workspaceApi } from "./api";
export const LazyAddProjectDialog = lazy(() =>
  import("./components/AddProjectDialog").then((m) => ({ default: m.AddProjectDialog })),
);
export type { AddProjectDialogProps } from "./components/AddProjectDialog";
export const LazyDeleteProjectDialog = lazy(() =>
  import("./components/DeleteProjectDialog").then((m) => ({ default: m.DeleteProjectDialog })),
);
export type { DeleteProjectDialogProps } from "./components/DeleteProjectDialog";
export const LazyDiffDrawer = lazy(() =>
  import("./components/DiffDrawer").then((m) => ({ default: m.DiffDrawer })),
);
export type { DiffDrawerProps } from "./components/DiffDrawer";
export const LazyFileExplorerDrawer = lazy(() =>
  import("./components/FileExplorerDrawer").then((m) => ({ default: m.FileExplorerDrawer })),
);
export const LazyPreviewDrawer = lazy(() =>
  import("./components/PreviewDrawer").then((m) => ({ default: m.PreviewDrawer })),
);
export type { PreviewDrawerProps } from "./components/PreviewDrawer";
export { extractLocalPreviewUrls, normalizeLocalPreviewUrl } from "./previewUrls";
export const LazyProjectMemoryPane = lazy(() =>
  import("./components/ProjectMemoryPane").then((m) => ({ default: m.ProjectMemoryPane })),
);
export type { ProjectMemoryPaneProps } from "./components/ProjectMemoryPane";
export { projectsApi } from "./projectsApi";
export { useProjectsStore, type ProjectsStoreState } from "./projectsStore";
export type { Project, ProjectMemory } from "./projectTypes";
export { useWorkspaceStore, type WorkspaceStoreState } from "./store";
export type {
  DiffFocus,
  DiffHunk,
  DiffStatus,
  DirectoryBrowseResponse,
  DirectoryEntry,
  FileDiff,
  FileFocus,
  FilePreview,
  MentionEntry,
  TreeNode,
  WorkspaceDiff,
  WorkspaceInfo,
  WorkspaceSearchMatch,
  WorkspaceSearchResponse,
} from "./types";
