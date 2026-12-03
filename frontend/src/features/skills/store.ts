import { create } from "zustand";
import { skillsApi } from "./api";
import type { InstalledSkill } from "./types";

export interface SkillsStoreState {
  installedSkills: InstalledSkill[];
  pinnedSkills: string[];
  pinSkill: (name: string) => void;
  unpinSkill: (name: string) => void;
  clearPinnedSkills: () => void;
  refreshInstalledSkills: (workspacePath?: string) => Promise<void>;
  reset: () => void;
}

export const useSkillsStore = create<SkillsStoreState>((set) => ({
  installedSkills: [],
  pinnedSkills: [],
  pinSkill: (name) =>
    set((s) => ({
      pinnedSkills: s.pinnedSkills.includes(name) ? s.pinnedSkills : [...s.pinnedSkills, name],
    })),
  unpinSkill: (name) =>
    set((s) => ({ pinnedSkills: s.pinnedSkills.filter((n) => n !== name) })),
  clearPinnedSkills: () => set({ pinnedSkills: [] }),
  refreshInstalledSkills: async (workspacePath) => {
    try {
      const res = await skillsApi.listInstalledSkills(workspacePath);
      if (Array.isArray(res)) set({ installedSkills: res });
    } catch {
      // Non-critical background skill list refresh
    }
  },
  reset: () => set({ installedSkills: [], pinnedSkills: [] }),
}));
