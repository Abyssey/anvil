import { downloadFromUrl } from "@/shared/download";
import { buildQuery, enc, fetchJson, postJson } from "@/shared/http";
import type {
  DirectoryBrowseResponse,
  FilePreview,
  TreeNode,
  WorkspaceDiff,
  WorkspaceInfo,
} from "./types";

export const workspaceApi = {
  getDefaultWorkspace: (): Promise<WorkspaceInfo> => fetchJson("/api/workspace/default"),
  validateWorkspace: (path: string): Promise<WorkspaceInfo> =>
    fetchJson(`/api/workspace/validate?path=${enc(path)}`),
  browseDirectories: (path?: string): Promise<DirectoryBrowseResponse> =>
    fetchJson(`/api/workspace/browse${path ? `?path=${enc(path)}` : ""}`),
  createDirectory: (parentPath: string, name: string): Promise<WorkspaceInfo> =>
    postJson("/api/workspace/mkdir", { parent_path: parentPath, name }),
  getWorkspaceTree: (path: string, relPath = "", maxDepth = 3): Promise<TreeNode[]> =>
    fetchJson(`/api/workspace/tree${buildQuery({ path, rel_path: relPath, max_depth: maxDepth })}`),
  getWorkspaceFile: (path: string, relPath: string): Promise<FilePreview> =>
    fetchJson(`/api/workspace/file${buildQuery({ path, rel_path: relPath })}`),
  getWorkspaceDownloadUrl: (path: string, relPath: string): string =>
    `/api/workspace/download${buildQuery({ path, rel_path: relPath })}`,
  downloadWorkspaceFile: (path: string, relPath: string): Promise<void> =>
    downloadFromUrl(
      workspaceApi.getWorkspaceDownloadUrl(path, relPath),
      relPath.split(/[\\/]/).filter(Boolean).pop() || "download",
    ),
  getWorkspaceDiff: (path: string): Promise<WorkspaceDiff> =>
    fetchJson(`/api/workspace/diff?path=${enc(path)}`),
  revertWorkspaceDiff: (path: string, files?: string[]): Promise<WorkspaceDiff> =>
    postJson("/api/workspace/diff/revert", { path, files: files ?? null }),
};
