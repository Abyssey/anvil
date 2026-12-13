export type DiffStatus = "modified" | "added" | "deleted" | "renamed" | "untracked";

export interface DirectoryEntry {
  name: string;
  path: string;
  is_git_repo: boolean;
}

export interface DirectoryBrowseResponse {
  current_path: string;
  parent_path: string | null;
  is_git_repo: boolean;
  branch: string;
  directories: DirectoryEntry[];
}

export interface WorkspaceInfo {
  path: string;
  name: string;
  is_git_repo: boolean;
  branch: string;
}

export interface TreeNode {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  children: TreeNode[];
}

export interface FilePreview {
  path: string;
  content: string;
  is_binary: boolean;
  truncated: boolean;
  size: number;
}

export interface DiffHunk {
  path: string;
  name: string;
  old_start: number;
  old_count: number;
  new_start: number;
  new_count: number;
  header: string;
  lines: string[];
}

export interface FileDiff {
  path: string;
  status: DiffStatus;
  hunks: DiffHunk[];
  preview_content?: string | null;
}

export interface WorkspaceDiff {
  workspace_path: string;
  branch: string;
  git_head: string;
  files: FileDiff[];
}

export interface DiffFocus {
  path: string;
  hunkName?: string;
}

export interface FileFocus {
  path: string;
  seq: number;
}

export interface WorkspaceSearchMatch {
  path: string;
  line?: number | null;
  text: string;
  kind: "file" | "content";
}

export interface WorkspaceSearchResponse {
  workspace_path: string;
  query: string;
  matches: WorkspaceSearchMatch[];
  truncated: boolean;
}

export interface MentionEntry {
  path: string;
  kind: "file" | "dir";
  size_bytes?: number | null;
}
