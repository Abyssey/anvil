import { create } from "zustand";
import { uiQualityApi } from "./uiQualityApi";
import type { UiQualityMode, UiQualityState } from "./uiQualityTypes";

export interface UiQualityStoreState {
  stateByProject: Record<string, UiQualityState>;
  isLoading: boolean;
  refreshState: (projectId?: string, workspacePath?: string) => Promise<UiQualityState | null>;
  updateProjectPolicy: (
    projectId: string,
    mode: UiQualityMode,
    autoFix: boolean,
  ) => Promise<UiQualityState>;
  reset: () => void;
}

export const useUiQualityStore = create<UiQualityStoreState>((set) => ({
  stateByProject: {},
  isLoading: false,

  refreshState: async (projectId, workspacePath) => {
    set({ isLoading: true });
    try {
      const state = await uiQualityApi.getState(projectId, workspacePath);
      const key = projectId || state.project_id || "__default";
      set((s) => ({ stateByProject: { ...s.stateByProject, [key]: state } }));
      return state;
    } catch {
      return null;
    } finally {
      set({ isLoading: false });
    }
  },

  updateProjectPolicy: async (projectId, mode, autoFix) => {
    const updated = await uiQualityApi.updateState({
      project_id: projectId,
      mode,
      auto_fix: autoFix,
    });
    set((s) => ({
      stateByProject: {
        ...s.stateByProject,
        [projectId]: {
          ...updated,
          target_has_custom_config:
            s.stateByProject[projectId]?.target_has_custom_config ??
            updated.target_has_custom_config,
        },
      },
    }));
    return updated;
  },

  reset: () => set({ stateByProject: {}, isLoading: false }),
}));
