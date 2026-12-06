import { create } from "zustand";
import { skillsApi } from "./api";
import type { InstalledSkill } from "./types";

export interface SkillsStoreState {
  installedSkills: InstalledSkill[];
  refreshInstalledSkills: (workspacePath?: string, projectId?: string) => Promise<void>;
  toggleSkillEnabled: (
    projectId: string,
    name: string,
    enabled: boolean,
    workspacePath?: string,
  ) => Promise<void>;
  reset: () => void;
}

export const useSkillsStore = create<SkillsStoreState>((set, get) => ({
  installedSkills: [],
  refreshInstalledSkills: async (workspacePath, projectId) => {
    try {
      const res = await skillsApi.listInstalledSkills(workspacePath, projectId);
      if (Array.isArray(res)) set({ installedSkills: res });
    } catch {
      // Non-critical background skill list refresh
    }
  },
  toggleSkillEnabled: async (projectId, name, enabled, workspacePath) => {
    const prev = get().installedSkills;
    set({
      installedSkills: prev.map((s) => (s.name === name ? { ...s, enabled } : s)),
    });
    try {
      await skillsApi.setSkillEnabled(projectId, name, enabled);
      await get().refreshInstalledSkills(workspacePath, projectId);
    } catch (err) {
      set({ installedSkills: prev });
      throw err;
    }
  },
  reset: () => set({ installedSkills: [] }),
}));
