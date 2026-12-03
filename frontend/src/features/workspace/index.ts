export { workspaceApi } from "./api";
export { DiffDrawer, type DiffDrawerProps } from "./components/DiffDrawer";
export { FileExplorerDrawer } from "./components/FileExplorerDrawer";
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
