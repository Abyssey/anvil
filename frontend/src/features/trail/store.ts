import { create } from "zustand";
import type { TrailCameraState } from "./trace/types";

export const MAX_TRAIL_CAMERAS = 32;

export interface TrailStoreState {
  trailCameras: Record<string, TrailCameraState>;
  getTrailCamera: (sessionId: string) => TrailCameraState | null;
  saveTrailCamera: (sessionId: string, camera: TrailCameraState) => void;
  evictSession: (sessionId: string) => void;
  reset: () => void;
}

export const useTrailStore = create<TrailStoreState>((set, get) => ({
  trailCameras: {},
  getTrailCamera: (sessionId) => get().trailCameras[sessionId] ?? null,
  saveTrailCamera: (sessionId, camera) =>
    set((s) => {
      const next: Record<string, TrailCameraState> = {};
      for (const [key, value] of Object.entries(s.trailCameras)) {
        if (key !== sessionId) next[key] = value;
      }
      next[sessionId] = camera;
      const keys = Object.keys(next);
      if (keys.length > MAX_TRAIL_CAMERAS) {
        for (const staleKey of keys.slice(0, keys.length - MAX_TRAIL_CAMERAS)) {
          delete next[staleKey];
        }
      }
      return { trailCameras: next };
    }),
  evictSession: (sessionId) =>
    set((s) => {
      if (!(sessionId in s.trailCameras)) return s;
      const next = { ...s.trailCameras };
      delete next[sessionId];
      return { trailCameras: next };
    }),
  reset: () => set({ trailCameras: {} }),
}));
