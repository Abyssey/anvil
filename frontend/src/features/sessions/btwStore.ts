import { create } from "zustand";
import { omitSessionKey } from "./storeHelpers";
import type { BtwState } from "./types";

const MAX_BTW_SESSIONS = 16;

export interface BtwStoreState {
  btwBySession: Record<string, BtwState>;
  startBtw: (sessionId: string, question: string) => void;
  appendBtwEvent: (sessionId: string, event: string, data: Record<string, unknown>) => void;
  appendBtwDeltas: (sessionId: string, answerDelta: string, thinkingDelta: string) => void;
  finishBtw: (sessionId: string, error?: string | null) => void;
  dismissBtw: (sessionId: string) => void;
  pruneSessions: (validIds: ReadonlySet<string>) => void;
  reset: () => void;
}

export const useBtwStore = create<BtwStoreState>((set) => ({
  btwBySession: {},
  startBtw: (sessionId, question) =>
    set((s) => {
      const next: Record<string, BtwState> = {};
      for (const [k, v] of Object.entries(s.btwBySession)) {
        if (k !== sessionId) next[k] = v;
      }
      next[sessionId] = {
        sessionId,
        question,
        thinking: "",
        answer: "",
        isStreaming: true,
        error: null,
      };
      const keys = Object.keys(next);
      while (keys.length > MAX_BTW_SESSIONS) {
        const oldest = keys.shift();
        if (oldest && oldest !== sessionId && !next[oldest]?.isStreaming) {
          delete next[oldest];
        } else if (!oldest) {
          break;
        }
      }
      return { btwBySession: next };
    }),
  appendBtwEvent: (sessionId, event, data) =>
    set((s) => {
      const cur = s.btwBySession[sessionId];
      if (!cur) return s;
      if (event === "thinking") {
        return {
          btwBySession: {
            ...s.btwBySession,
            [sessionId]: { ...cur, thinking: cur.thinking + String(data.text ?? "") },
          },
        };
      }
      if (event === "token") {
        return {
          btwBySession: {
            ...s.btwBySession,
            [sessionId]: { ...cur, answer: cur.answer + String(data.text ?? "") },
          },
        };
      }
      if (event === "error") {
        return {
          btwBySession: {
            ...s.btwBySession,
            [sessionId]: {
              ...cur,
              isStreaming: false,
              error: String(data.message ?? "Side question failed"),
            },
          },
        };
      }
      if (event === "done") {
        return {
          btwBySession: { ...s.btwBySession, [sessionId]: { ...cur, isStreaming: false } },
        };
      }
      return s;
    }),
  appendBtwDeltas: (sessionId, answerDelta, thinkingDelta) =>
    set((s) => {
      const cur = s.btwBySession[sessionId];
      if (!cur || (!answerDelta && !thinkingDelta)) return s;
      return {
        btwBySession: {
          ...s.btwBySession,
          [sessionId]: {
            ...cur,
            ...(answerDelta ? { answer: cur.answer + answerDelta } : {}),
            ...(thinkingDelta ? { thinking: cur.thinking + thinkingDelta } : {}),
          },
        },
      };
    }),
  finishBtw: (sessionId, error = null) =>
    set((s) => {
      const cur = s.btwBySession[sessionId];
      if (!cur) return s;
      return {
        btwBySession: {
          ...s.btwBySession,
          [sessionId]: { ...cur, isStreaming: false, error: error ?? cur.error },
        },
      };
    }),
  dismissBtw: (sessionId) =>
    set((s) => ({ btwBySession: omitSessionKey(s.btwBySession, sessionId) })),
  pruneSessions: (validIds) =>
    set((s) => {
      let changed = false;
      const next: Record<string, BtwState> = {};
      for (const [k, v] of Object.entries(s.btwBySession)) {
        if (validIds.has(k) || v.isStreaming) next[k] = v;
        else changed = true;
      }
      return changed ? { btwBySession: next } : s;
    }),
  reset: () => set({ btwBySession: {} }),
}));
