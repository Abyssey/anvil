import { create } from "zustand";
import {
  clearLLMSettings,
  loadLLMSettings,
  saveLLMSettings,
  type LLMSettings,
} from "@/shared/settings";

export interface AgentStoreState {
  settings: LLMSettings;
  hydrateSettings: () => void;
  updateSettings: (next: LLMSettings) => LLMSettings;
  clearSettings: () => LLMSettings;
  reset: () => void;
}

export const useAgentStore = create<AgentStoreState>((set) => ({
  settings: loadLLMSettings(),
  hydrateSettings: () => set({ settings: loadLLMSettings() }),
  updateSettings: (next) => {
    const saved = saveLLMSettings(next);
    set({ settings: saved });
    return saved;
  },
  clearSettings: () => {
    const cleared = clearLLMSettings();
    set({ settings: cleared });
    return cleared;
  },
  reset: () => set({ settings: loadLLMSettings() }),
}));
