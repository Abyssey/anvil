import { create } from "zustand";
import type { TrailCameraState } from "./trace/types";

export interface TrailStoreState {
  trailCameras: Record<string, TrailCameraState>;
  getTrailCamera: (sessionId: string) => TrailCameraState | null;
  saveTrailCamera: (sessionId: string, camera: TrailCameraState) => void;
  reset: () => void;
}

export const useTrailStore = create<TrailStoreState>((set, get) => ({
  trailCameras: {},
  getTrailCamera: (sessionId) => get().trailCameras[sessionId] ?? null,
  saveTrailCamera: (sessionId, camera) =>
    set((s) => ({
      trailCameras: { ...s.trailCameras, [sessionId]: camera },
    })),
  reset: () => set({ trailCameras: {} }),
}));
