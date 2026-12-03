import { create } from "zustand";
import {
  clearLLMSettings,
  loadLLMSettings,
  saveLLMSettings,
  type LLMSettings,
} from "@/shared/settings";
import type { TrailCameraState } from "./trace/types";

export interface AgentStoreState {
  settings: LLMSettings;
  trailCameras: Record<string, TrailCameraState>;
  hydrateSettings: () => void;
  updateSettings: (next: LLMSettings) => LLMSettings;
  clearSettings: () => LLMSettings;
  getTrailCamera: (sessionId: string) => TrailCameraState | null;
  saveTrailCamera: (sessionId: string, camera: TrailCameraState) => void;
  reset: () => void;
}

export const useAgentStore = create<AgentStoreState>((set, get) => ({
  settings: loadLLMSettings(),
  trailCameras: {},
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
  getTrailCamera: (sessionId) => get().trailCameras[sessionId] ?? null,
  saveTrailCamera: (sessionId, camera) =>
    set((s) => ({
      trailCameras: { ...s.trailCameras, [sessionId]: camera },
    })),
  reset: () => set({ settings: loadLLMSettings(), trailCameras: {} }),
}));
