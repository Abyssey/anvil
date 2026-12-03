import { create } from "zustand";
import { applyStreamEvent, createInitialStreamingState, mergeMessagePage } from "./streamReducer";
import type {
  ChatMessage,
  QueuedPrompt,
  RunMode,
  Session,
  StreamEvent,
  StreamingAssistantDraft,
} from "./types";

export interface RewoundDraft {
  text: string;
  seq: number;
}

export interface SessionsStoreState {
  sessions: Session[];
  activeSession: Session | null;
  messages: ChatMessage[];
  turnDurationsMs: Record<string, number>;
  hasMoreMessages: boolean;
  isLoadingOlderMessages: boolean;
  streamingAssistant: StreamingAssistantDraft | null;
  isStreaming: boolean;
  isCompacting: boolean;
  mode: RunMode;
  streamError: string | null;
  composerDraft: string;
  rewoundDraft: RewoundDraft | null;
  queuedBySession: Record<string, QueuedPrompt[]>;
  queuePausedBySession: Record<string, boolean>;

  setSessions: (sessions: Session[]) => void;
  upsertSession: (session: Session) => void;
  setActiveSession: (session: Session | null) => void;
  applyActiveSession: (session: Session) => void;
  setMessages: (messages: ChatMessage[]) => void;
  appendMessages: (items: readonly ChatMessage[]) => void;
  prependOlderPage: (older: readonly ChatMessage[], hasMore: boolean) => void;
  setHasMoreMessages: (hasMore: boolean) => void;
  setIsLoadingOlderMessages: (loading: boolean) => void;
  recordTurnDuration: (messageId: string, durationMs: number) => void;
  startStreaming: (startedAtMs: number) => void;
  applyStreamingEvent: (
    event: StreamEvent,
    options?: { nowMs?: number; toolStartedAt?: Map<string, number> },
  ) => void;
  stopStreamingState: () => void;
  setIsCompacting: (compacting: boolean) => void;
  setMode: (mode: RunMode) => void;
  setStreamError: (error: string | null) => void;
  setComposerDraft: (draft: string) => void;
  setRewoundDraft: (draft: RewoundDraft | null) => void;
  updateSessionQueue: (sessionId: string, updater: (prev: QueuedPrompt[]) => QueuedPrompt[]) => void;
  setSessionQueuePaused: (sessionId: string, paused: boolean) => void;
  resetActiveView: () => void;
  reset: () => void;
}

export const useSessionsStore = create<SessionsStoreState>((set) => ({
  sessions: [],
  activeSession: null,
  messages: [],
  turnDurationsMs: {},
  hasMoreMessages: false,
  isLoadingOlderMessages: false,
  streamingAssistant: null,
  isStreaming: false,
  isCompacting: false,
  mode: "ask",
  streamError: null,
  composerDraft: "",
  rewoundDraft: null,
  queuedBySession: {},
  queuePausedBySession: {},

  setSessions: (sessions) => set({ sessions }),
  upsertSession: (session) =>
    set((s) => ({
      sessions: [session, ...s.sessions.filter((x) => x.id !== session.id)],
    })),
  setActiveSession: (activeSession) => set({ activeSession }),
  applyActiveSession: (updated) =>
    set((s) => ({
      activeSession: updated,
      sessions: s.sessions.map((item) => (item.id === updated.id ? updated : item)),
    })),
  setMessages: (messages) => set({ messages }),
  appendMessages: (items) =>
    set((s) => (items.length > 0 ? { messages: [...s.messages, ...items] } : s)),
  prependOlderPage: (older, hasMore) =>
    set((s) => ({
      messages: mergeMessagePage(s.messages, older),
      hasMoreMessages: hasMore,
    })),
  setHasMoreMessages: (hasMoreMessages) => set({ hasMoreMessages }),
  setIsLoadingOlderMessages: (isLoadingOlderMessages) => set({ isLoadingOlderMessages }),
  recordTurnDuration: (messageId, durationMs) =>
    set((s) => ({
      turnDurationsMs: { ...s.turnDurationsMs, [messageId]: durationMs },
    })),
  startStreaming: (startedAtMs) =>
    set({
      isStreaming: true,
      streamError: null,
      streamingAssistant: createInitialStreamingState(startedAtMs),
    }),
  applyStreamingEvent: (event, options) =>
    set((s) => ({
      streamingAssistant: applyStreamEvent(s.streamingAssistant, event, options),
    })),
  stopStreamingState: () => set({ isStreaming: false, streamingAssistant: null }),
  setIsCompacting: (isCompacting) => set({ isCompacting }),
  setMode: (mode) => set({ mode }),
  setStreamError: (streamError) => set({ streamError }),
  setComposerDraft: (composerDraft) => set({ composerDraft }),
  setRewoundDraft: (rewoundDraft) => set({ rewoundDraft }),
  updateSessionQueue: (sessionId, updater) =>
    set((s) => ({
      queuedBySession: {
        ...s.queuedBySession,
        [sessionId]: updater(s.queuedBySession[sessionId] ?? []),
      },
    })),
  setSessionQueuePaused: (sessionId, paused) =>
    set((s) => ({
      queuePausedBySession: { ...s.queuePausedBySession, [sessionId]: paused },
    })),
  resetActiveView: () =>
    set({
      activeSession: null,
      messages: [],
      turnDurationsMs: {},
      streamingAssistant: null,
      isStreaming: false,
      isCompacting: false,
      streamError: null,
      hasMoreMessages: false,
      isLoadingOlderMessages: false,
      composerDraft: "",
      rewoundDraft: null,
    }),
  reset: () =>
    set({
      sessions: [],
      activeSession: null,
      messages: [],
      turnDurationsMs: {},
      hasMoreMessages: false,
      isLoadingOlderMessages: false,
      streamingAssistant: null,
      isStreaming: false,
      isCompacting: false,
      mode: "ask",
      streamError: null,
      composerDraft: "",
      rewoundDraft: null,
      queuedBySession: {},
      queuePausedBySession: {},
    }),
}));
