import { create } from "zustand";
import type { WaterfallFilter } from "./trace/types";

export const MAX_TRAIL_SESSIONS = 32;

export interface TrailStoreState {
  spanFilter: WaterfallFilter;
  collapsedBySession: Record<string, Record<string, boolean>>;
  setSpanFilter: (filter: WaterfallFilter) => void;
  isSpanCollapsed: (sessionId: string, spanId: string) => boolean;
  toggleSpanCollapsed: (sessionId: string, spanId: string) => void;
  evictSession: (sessionId: string) => void;
  reset: () => void;
}

export const useTrailStore = create<TrailStoreState>((set, get) => ({
  spanFilter: "all",
  collapsedBySession: {},
  setSpanFilter: (spanFilter) => set({ spanFilter }),
  isSpanCollapsed: (sessionId, spanId) => Boolean(get().collapsedBySession[sessionId]?.[spanId]),
  toggleSpanCollapsed: (sessionId, spanId) =>
    set((s) => {
      const next: Record<string, Record<string, boolean>> = {};
      for (const [key, value] of Object.entries(s.collapsedBySession)) {
        if (key !== sessionId) next[key] = value;
      }
      const prevMap = s.collapsedBySession[sessionId] ?? {};
      next[sessionId] = { ...prevMap, [spanId]: !prevMap[spanId] };
      const keys = Object.keys(next);
      if (keys.length > MAX_TRAIL_SESSIONS) {
        for (const staleKey of keys.slice(0, keys.length - MAX_TRAIL_SESSIONS)) {
          delete next[staleKey];
        }
      }
      return { collapsedBySession: next };
    }),
  evictSession: (sessionId) =>
    set((s) => {
      if (!(sessionId in s.collapsedBySession)) return s;
      const next = { ...s.collapsedBySession };
      delete next[sessionId];
      return { collapsedBySession: next };
    }),
  reset: () => set({ spanFilter: "all", collapsedBySession: {} }),
}));
