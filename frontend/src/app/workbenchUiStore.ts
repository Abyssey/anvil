import { create } from "zustand";
import type { PendingWorktreeDelete } from "@/features/sessions";

export type RightDrawerTab = "artifacts" | "files" | "diff" | null;
export type WorkspaceView = "chat" | "trail";
export type SettingsTab = "llm" | "skills" | "mcp" | "memory" | "ui_quality";

export interface TrailFocusRequest {
  nodeId: string;
  seq: number;
}

export interface WorkbenchUiStoreState {
  settingsTab: SettingsTab | null;
  addProjectOpen: boolean;
  commandPaletteOpen: boolean;
  workspaceView: WorkspaceView;
  rightDrawerTab: RightDrawerTab;
  trailFocusNode: TrailFocusRequest | null;
  pendingWorktreeDelete: PendingWorktreeDelete | null;

  openSettings: (tab?: SettingsTab) => void;
  setSettingsTab: (tab: SettingsTab) => void;
  closeSettings: () => void;
  openAddProject: () => void;
  closeAddProject: () => void;
  openSkills: () => void;
  openMcp: () => void;
  openMemory: () => void;
  openUiQuality: () => void;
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
  settingsTab: null,
  addProjectOpen: false,
  commandPaletteOpen: false,
  workspaceView: "chat",
  rightDrawerTab: "files",
  trailFocusNode: null,
  pendingWorktreeDelete: null,

  openSettings: (tab = "llm") => set({ settingsTab: tab }),
  setSettingsTab: (settingsTab) => set({ settingsTab }),
  closeSettings: () => set({ settingsTab: null }),
  openAddProject: () => set({ addProjectOpen: true }),
  closeAddProject: () => set({ addProjectOpen: false }),
  openSkills: () => set({ settingsTab: "skills" }),
  openMcp: () => set({ settingsTab: "mcp" }),
  openMemory: () => set({ settingsTab: "memory" }),
  openUiQuality: () => set({ settingsTab: "ui_quality" }),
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
      settingsTab: null,
      addProjectOpen: false,
      commandPaletteOpen: false,
      workspaceView: "chat",
      rightDrawerTab: "files",
      trailFocusNode: null,
      pendingWorktreeDelete: null,
    }),
}));
