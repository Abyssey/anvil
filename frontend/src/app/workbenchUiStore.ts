import { create } from "zustand";
import type { PendingWorktreeDelete } from "@/features/sessions";

export type RightDrawerTab = "artifacts" | "files" | "diff" | null;
export type WorkspaceView = "chat" | "trail";

export interface TrailFocusRequest {
  nodeId: string;
  seq: number;
}

export interface WorkbenchUiStoreState {
  settingsOpen: boolean;
  addProjectOpen: boolean;
  skillsOpen: boolean;
  mcpOpen: boolean;
  memoryOpen: boolean;
  commandPaletteOpen: boolean;
  workspaceView: WorkspaceView;
  rightDrawerTab: RightDrawerTab;
  trailFocusNode: TrailFocusRequest | null;
  pendingWorktreeDelete: PendingWorktreeDelete | null;

  openSettings: () => void;
  closeSettings: () => void;
  openAddProject: () => void;
  closeAddProject: () => void;
  openSkills: () => void;
  closeSkills: () => void;
  openMcp: () => void;
  closeMcp: () => void;
  openMemory: () => void;
  closeMemory: () => void;
  openCommandPalette: () => void;
  closeCommandPalette: () => void;
  toggleCommandPalette: () => void;
  setWorkspaceView: (view: WorkspaceView) => void;
  setRightDrawerTab: (tab: RightDrawerTab) => void;
  focusTrailNode: (nodeId: string) => void;
  setPendingWorktreeDelete: (pending: PendingWorktreeDelete | null) => void;
  reset: () => void;
}

export const useWorkbenchUiStore = create<WorkbenchUiStoreState>((set) => ({
  settingsOpen: false,
  addProjectOpen: false,
  skillsOpen: false,
  mcpOpen: false,
  memoryOpen: false,
  commandPaletteOpen: false,
  workspaceView: "chat",
  rightDrawerTab: "files",
  trailFocusNode: null,
  pendingWorktreeDelete: null,

  openSettings: () => set({ settingsOpen: true }),
  closeSettings: () => set({ settingsOpen: false }),
  openAddProject: () => set({ addProjectOpen: true }),
  closeAddProject: () => set({ addProjectOpen: false }),
  openSkills: () => set({ skillsOpen: true }),
  closeSkills: () => set({ skillsOpen: false }),
  openMcp: () => set({ mcpOpen: true }),
  closeMcp: () => set({ mcpOpen: false }),
  openMemory: () => set({ memoryOpen: true }),
  closeMemory: () => set({ memoryOpen: false }),
  openCommandPalette: () => set({ commandPaletteOpen: true }),
  closeCommandPalette: () => set({ commandPaletteOpen: false }),
  toggleCommandPalette: () => set((s) => ({ commandPaletteOpen: !s.commandPaletteOpen })),
  setWorkspaceView: (workspaceView) => set({ workspaceView }),
  setRightDrawerTab: (rightDrawerTab) => set({ rightDrawerTab }),
  focusTrailNode: (nodeId) =>
    set({
      workspaceView: "trail",
      trailFocusNode: { nodeId, seq: Date.now() },
    }),
  setPendingWorktreeDelete: (pendingWorktreeDelete) => set({ pendingWorktreeDelete }),
  reset: () =>
    set({
      settingsOpen: false,
      addProjectOpen: false,
      skillsOpen: false,
      mcpOpen: false,
      memoryOpen: false,
      commandPaletteOpen: false,
      workspaceView: "chat",
      rightDrawerTab: "files",
      trailFocusNode: null,
      pendingWorktreeDelete: null,
    }),
}));
