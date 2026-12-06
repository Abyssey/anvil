export { workspaceApi } from "./api";
export { AddProjectDialog, type AddProjectDialogProps } from "./components/AddProjectDialog";
export { DeleteProjectDialog, type DeleteProjectDialogProps } from "./components/DeleteProjectDialog";
export { DiffDrawer, type DiffDrawerProps } from "./components/DiffDrawer";
export { FileExplorerDrawer } from "./components/FileExplorerDrawer";
export { ProjectMemoryDialog, type ProjectMemoryDialogProps } from "./components/ProjectMemoryDialog";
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
  FilePreview,
  TreeNode,
  WorkspaceDiff,
  WorkspaceInfo,
} from "./types";
