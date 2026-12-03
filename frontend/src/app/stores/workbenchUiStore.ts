import { create } from "zustand";

export type RightDrawerTab = "artifacts" | "files" | "diff" | null;
export type WorkspaceView = "chat" | "split" | "trail";

export interface TrailFocusRequest {
  nodeId: string;
  seq: number;
}

export interface WorkbenchUiStoreState {
  settingsOpen: boolean;
  addProjectOpen: boolean;
  skillsOpen: boolean;
  memoryOpen: boolean;
  workspaceView: WorkspaceView;
  rightDrawerTab: RightDrawerTab;
  trailFocusNode: TrailFocusRequest | null;

  openSettings: () => void;
  closeSettings: () => void;
  openAddProject: () => void;
  closeAddProject: () => void;
  openSkills: () => void;
  closeSkills: () => void;
  openMemory: () => void;
  closeMemory: () => void;
  setWorkspaceView: (view: WorkspaceView) => void;
  setRightDrawerTab: (tab: RightDrawerTab) => void;
  focusTrailNode: (nodeId: string) => void;
  reset: () => void;
}

export const useWorkbenchUiStore = create<WorkbenchUiStoreState>((set) => ({
  settingsOpen: false,
  addProjectOpen: false,
  skillsOpen: false,
  memoryOpen: false,
  workspaceView: "chat",
  rightDrawerTab: "files",
  trailFocusNode: null,

  openSettings: () => set({ settingsOpen: true }),
  closeSettings: () => set({ settingsOpen: false }),
  openAddProject: () => set({ addProjectOpen: true }),
  closeAddProject: () => set({ addProjectOpen: false }),
  openSkills: () => set({ skillsOpen: true }),
  closeSkills: () => set({ skillsOpen: false }),
  openMemory: () => set({ memoryOpen: true }),
  closeMemory: () => set({ memoryOpen: false }),
  setWorkspaceView: (workspaceView) => set({ workspaceView }),
  setRightDrawerTab: (rightDrawerTab) => set({ rightDrawerTab }),
  focusTrailNode: (nodeId) =>
    set((s) => ({
      workspaceView: s.workspaceView === "chat" ? "split" : s.workspaceView,
      trailFocusNode: { nodeId, seq: Date.now() },
    })),
  reset: () =>
    set({
      settingsOpen: false,
      addProjectOpen: false,
      skillsOpen: false,
      memoryOpen: false,
      workspaceView: "chat",
      rightDrawerTab: "files",
      trailFocusNode: null,
    }),
}));
