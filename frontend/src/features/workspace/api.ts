import { downloadFromUrl } from "@/shared/download";
import { buildQuery, del, enc, fetchJson, postJson, sendJson } from "@/shared/http";
import type {
  DirectoryBrowseResponse,
  FilePreview,
  MentionEntry,
  TreeNode,
  WorkspaceDiff,
  WorkspaceInfo,
  WorkspaceSearchResponse,
} from "./types";

export const workspaceApi = {
  getDefaultWorkspace: (): Promise<WorkspaceInfo> => fetchJson("/api/workspace/default"),
  validateWorkspace: (path: string): Promise<WorkspaceInfo> =>
    fetchJson(`/api/workspace/validate?path=${enc(path)}`),
  browseDirectories: (path?: string): Promise<DirectoryBrowseResponse> =>
    fetchJson(`/api/workspace/browse${path ? `?path=${enc(path)}` : ""}`),
  createDirectory: (parentPath: string, name: string): Promise<WorkspaceInfo> =>
    postJson("/api/workspace/mkdir", { parent_path: parentPath, name }),
  getWorkspaceTree: (
    path: string,
    relPath = "",
    maxDepth = 3,
    signal?: AbortSignal,
  ): Promise<TreeNode[]> =>
    fetchJson(`/api/workspace/tree${buildQuery({ path, rel_path: relPath, max_depth: maxDepth })}`, {
      signal,
    }),
  getWorkspaceFile: (path: string, relPath: string, signal?: AbortSignal): Promise<FilePreview> =>
    fetchJson(`/api/workspace/file${buildQuery({ path, rel_path: relPath })}`, { signal }),
  writeWorkspaceFile: (
    path: string,
    relPath: string,
    content: string,
    createOnly = false,
  ): Promise<FilePreview> =>
    sendJson("PUT", "/api/workspace/file", {
      path,
      rel_path: relPath,
      content,
      create_only: createOnly,
    }),
  createWorkspaceFolder: (path: string, relPath: string): Promise<TreeNode> =>
    postJson("/api/workspace/folder", { path, rel_path: relPath }),
  moveWorkspaceEntry: (
    path: string,
    srcPath: string,
    dstPath: string,
  ): Promise<{ src_path: string; dst_path: string }> =>
    postJson("/api/workspace/move", { path, src_path: srcPath, dst_path: dstPath }),
  deleteWorkspaceEntry: (path: string, relPath: string): Promise<void> =>
    del(`/api/workspace/file${buildQuery({ path, rel_path: relPath })}`),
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
  searchWorkspace: (
    path: string,
    q: string,
    limit = 40,
    signal?: AbortSignal,
  ): Promise<WorkspaceSearchResponse> =>
    fetchJson(`/api/workspace/search${buildQuery({ path, q, limit })}`, { signal }),
  listMentionPaths: (
    path: string,
    q = "",
    limit = 40,
    signal?: AbortSignal,
  ): Promise<MentionEntry[]> =>
    fetchJson(`/api/workspace/paths${buildQuery({ path, q, limit })}`, { signal }),
};
