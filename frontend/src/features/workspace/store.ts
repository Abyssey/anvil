import { create } from "zustand";
import { workspaceApi } from "./api";
import type { DiffFocus, FileFocus, WorkspaceDiff, WorkspaceInfo } from "./types";

export interface WorkspaceStoreState {
  workspacePath: string;
  workspaceInfo: WorkspaceInfo | null;
  workspaceError: string | null;
  diff: WorkspaceDiff | null;
  diffFocus: DiffFocus | null;
  fileFocus: FileFocus | null;
  treeRevision: number;
  setWorkspace: (workspacePath: string, workspaceInfo: WorkspaceInfo | null) => void;
  setWorkspaceError: (workspaceError: string | null) => void;
  setDiff: (diff: WorkspaceDiff | null) => void;
  setDiffFocus: (diffFocus: DiffFocus | null) => void;
  setFileFocus: (fileFocus: FileFocus | null) => void;
  bumpTreeRevision: () => void;
  refreshDiff: (workspacePath?: string) => Promise<void>;
  reset: () => void;
}

export const useWorkspaceStore = create<WorkspaceStoreState>((set, get) => ({
  workspacePath: "",
  workspaceInfo: null,
  workspaceError: null,
  diff: null,
  diffFocus: null,
  fileFocus: null,
  treeRevision: 0,
  setWorkspace: (workspacePath, workspaceInfo) => set({ workspacePath, workspaceInfo }),
  setWorkspaceError: (workspaceError) => set({ workspaceError }),
  setDiff: (diff) => set({ diff }),
  setDiffFocus: (diffFocus) => set({ diffFocus }),
  setFileFocus: (fileFocus) => set({ fileFocus }),
  bumpTreeRevision: () => set((s) => ({ treeRevision: s.treeRevision + 1 })),
  refreshDiff: async (pathOverride) => {
    const target = pathOverride ?? get().workspacePath;
    if (!target) {
      set({ diff: null });
      return;
    }
    try {
      const diff = await workspaceApi.getWorkspaceDiff(target);
      if (get().workspacePath === target) set({ diff });
    } catch {
      // Preserve last known diff snapshot on transient refresh failure
    }
  },
  reset: () =>
    set({
      workspacePath: "",
      workspaceInfo: null,
      workspaceError: null,
      diff: null,
      diffFocus: null,
      fileFocus: null,
      treeRevision: 0,
    }),
}));
