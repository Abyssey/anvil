import { create } from "zustand";
import { applyStreamEvent, createInitialStreamingState, mergeMessagePage } from "./streamReducer";
import type {
  ChatMessage,
  QueuedPrompt,
  RunMode,
  Session,
  SessionNotice,
  SessionStreamEntry,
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
  streamingBySession: Record<string, SessionStreamEntry>;
  errorsBySession: Record<string, string | null>;
  noticeBySession: Record<string, SessionNotice | null>;
  mode: RunMode;
  streamError: string | null;
  composerDraft: string;
  rewoundDraft: RewoundDraft | null;
  queuedBySession: Record<string, QueuedPrompt[]>;
  queuePausedBySession: Record<string, boolean>;

  setSessions: (sessions: Session[]) => void;
  upsertSession: (session: Session) => void;
  setSessionStatus: (
    sessionId: string,
    status: Session["status"],
    pendingInterrupt?: Session["pending_interrupt"],
  ) => void;
  setActiveSession: (session: Session | null) => void;
  applyActiveSession: (session: Session) => void;
  setMessages: (messages: ChatMessage[]) => void;
  appendMessages: (items: readonly ChatMessage[]) => void;
  prependOlderPage: (older: readonly ChatMessage[], hasMore: boolean) => void;
  setHasMoreMessages: (hasMore: boolean) => void;
  setIsLoadingOlderMessages: (loading: boolean) => void;
  recordTurnDuration: (messageId: string, durationMs: number) => void;
  startSessionStreaming: (
    sessionId: string,
    startedAtMs: number,
    localMessages?: readonly ChatMessage[],
  ) => void;
  applySessionStreamingEvent: (
    sessionId: string,
    event: StreamEvent,
    options?: { nowMs?: number; toolStartedAt?: Map<string, number> },
  ) => void;
  stopSessionStreamingState: (
    sessionId: string,
    finalStatus?: Session["status"],
  ) => void;
  setSessionStreamError: (sessionId: string, error: string | null) => void;
  setSessionNotice: (sessionId: string, notice: SessionNotice) => void;
  clearSessionNotice: (sessionId: string) => void;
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
  evictSession: (sessionId: string) => void;
  resetActiveView: () => void;
  reset: () => void;
}

const sortSessions = (items: Session[]): Session[] =>
  [...items].sort((a, b) => {
    const pinDiff = Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned));
    if (pinDiff !== 0) return pinDiff;
    const tb = Date.parse(b.updated_at);
    const ta = Date.parse(a.updated_at);
    return Number.isFinite(tb) && Number.isFinite(ta) ? tb - ta : 0;
  });

const syncActiveFields = (
  s: SessionsStoreState,
  session: Session | null,
): Pick<SessionsStoreState, "activeSession" | "isStreaming" | "streamingAssistant" | "streamError"> => {
  const activeRun = session ? s.streamingBySession[session.id] : undefined;
  const err = session ? (s.errorsBySession[session.id] ?? null) : null;
  const normalized =
    session && activeRun && session.status !== "running"
      ? { ...session, status: "running" as const }
      : session;
  return {
    activeSession: normalized,
    isStreaming: Boolean(activeRun),
    streamingAssistant: activeRun?.streamingAssistant ?? null,
    streamError: err,
  };
};

export const useSessionsStore = create<SessionsStoreState>((set, get) => ({
  sessions: [],
  activeSession: null,
  messages: [],
  turnDurationsMs: {},
  hasMoreMessages: false,
  isLoadingOlderMessages: false,
  streamingAssistant: null,
  isStreaming: false,
  isCompacting: false,
  streamingBySession: {},
  errorsBySession: {},
  noticeBySession: {},
  mode: "ask",
  streamError: null,
  composerDraft: "",
  rewoundDraft: null,
  queuedBySession: {},
  queuePausedBySession: {},

  setSessions: (sessions) =>
    set((s) => ({
      sessions: sortSessions(
        sessions.map((item) =>
          s.streamingBySession[item.id] && item.status !== "running"
            ? { ...item, status: "running" as const }
            : item,
        ),
      ),
    })),
  upsertSession: (session) =>
    set((s) => ({
      sessions: sortSessions([session, ...s.sessions.filter((x) => x.id !== session.id)]),
    })),
  setSessionStatus: (sessionId, status, pendingInterrupt) =>
    set((s) => {
      const updateItem = (item: Session): Session =>
        item.id === sessionId
          ? {
              ...item,
              status,
              ...(pendingInterrupt !== undefined ? { pending_interrupt: pendingInterrupt } : {}),
            }
          : item;
      return {
        sessions: s.sessions.map(updateItem),
        activeSession: s.activeSession ? updateItem(s.activeSession) : null,
      };
    }),
  setActiveSession: (session) => set((s) => syncActiveFields(s, session)),
  applyActiveSession: (updated) =>
    set((s) => {
      const synced = syncActiveFields(s, updated);
      const effective = synced.activeSession ?? updated;
      return {
        ...synced,
        sessions: sortSessions(
          s.sessions.map((item) => (item.id === updated.id ? effective : item)),
        ),
      };
    }),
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
  startSessionStreaming: (sessionId, startedAtMs, localMessages = []) =>
    set((s) => {
      const draft = createInitialStreamingState(startedAtMs);
      const nextBy = {
        ...s.streamingBySession,
        [sessionId]: { streamingAssistant: draft, localMessages: [...localMessages], startedAtMs },
      };
      const nextErrs = { ...s.errorsBySession, [sessionId]: null };
      const nextNotices = { ...s.noticeBySession, [sessionId]: null };
      const nextSessions = s.sessions.map((item) =>
        item.id === sessionId ? { ...item, status: "running" as const, pending_interrupt: null } : item,
      );
      const isCur = s.activeSession?.id === sessionId;
      return {
        streamingBySession: nextBy,
        errorsBySession: nextErrs,
        noticeBySession: nextNotices,
        sessions: nextSessions,
        ...(isCur
          ? {
              isStreaming: true,
              streamingAssistant: draft,
              streamError: null,
              activeSession: s.activeSession
                ? { ...s.activeSession, status: "running" as const, pending_interrupt: null }
                : null,
              messages: localMessages.length > 0 ? [...s.messages, ...localMessages] : s.messages,
            }
          : {}),
      };
    }),
  applySessionStreamingEvent: (sessionId, event, options) =>
    set((s) => {
      const entry = s.streamingBySession[sessionId];
      if (!entry) return s;
      const nextDraft =
        applyStreamEvent(entry.streamingAssistant, event, options) ?? entry.streamingAssistant;
      const nextEntry: SessionStreamEntry = {
        ...entry,
        streamingAssistant: nextDraft,
        localMessages: event.event === "steer_applied" ? [] : entry.localMessages,
        startedAtMs: event.event === "steer_applied" ? (options?.nowMs ?? entry.startedAtMs) : entry.startedAtMs,
      };
      const nextBy = { ...s.streamingBySession, [sessionId]: nextEntry };
      return s.activeSession?.id === sessionId
        ? { streamingBySession: nextBy, streamingAssistant: nextDraft }
        : { streamingBySession: nextBy };
    }),
  stopSessionStreamingState: (sessionId, finalStatus) =>
    set((s) => {
      const nextBy = { ...s.streamingBySession };
      delete nextBy[sessionId];
      const nextNotices = { ...s.noticeBySession };
      delete nextNotices[sessionId];
      const nextSessions = finalStatus
        ? s.sessions.map((item) => (item.id === sessionId ? { ...item, status: finalStatus } : item))
        : s.sessions;
      const isCur = s.activeSession?.id === sessionId;
      return {
        streamingBySession: nextBy,
        noticeBySession: nextNotices,
        sessions: nextSessions,
        ...(isCur
          ? {
              isStreaming: false,
              streamingAssistant: null,
              activeSession:
                finalStatus && s.activeSession
                  ? { ...s.activeSession, status: finalStatus }
                  : s.activeSession,
            }
          : {}),
      };
    }),
  setSessionStreamError: (sessionId, error) =>
    set((s) => ({
      errorsBySession: { ...s.errorsBySession, [sessionId]: error },
      ...(s.activeSession?.id === sessionId ? { streamError: error } : {}),
    })),
  setSessionNotice: (sessionId, notice) =>
    set((s) => ({
      noticeBySession: { ...s.noticeBySession, [sessionId]: notice },
    })),
  clearSessionNotice: (sessionId) =>
    set((s) => {
      const next = { ...s.noticeBySession };
      delete next[sessionId];
      return { noticeBySession: next };
    }),
  startStreaming: (startedAtMs) => {
    const sid = get().activeSession?.id;
    if (sid) {
      get().startSessionStreaming(sid, startedAtMs);
      return;
    }
    set({
      isStreaming: true,
      streamError: null,
      streamingAssistant: createInitialStreamingState(startedAtMs),
    });
  },
  applyStreamingEvent: (event, options) => {
    const sid = get().activeSession?.id;
    if (sid && get().streamingBySession[sid]) {
      get().applySessionStreamingEvent(sid, event, options);
      return;
    }
    set((s) => ({
      streamingAssistant: applyStreamEvent(s.streamingAssistant, event, options),
    }));
  },
  stopStreamingState: () => {
    const sid = get().activeSession?.id;
    if (sid && get().streamingBySession[sid]) {
      get().stopSessionStreamingState(sid);
      return;
    }
    set({ isStreaming: false, streamingAssistant: null });
  },
  setIsCompacting: (isCompacting) => set({ isCompacting }),
  setMode: (mode) => set({ mode }),
  setStreamError: (streamError) =>
    set((s) => ({
      streamError,
      ...(s.activeSession
        ? { errorsBySession: { ...s.errorsBySession, [s.activeSession.id]: streamError } }
        : {}),
    })),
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
  evictSession: (sessionId) =>
    set((s) => {
      const streamingBySession = { ...s.streamingBySession };
      const errorsBySession = { ...s.errorsBySession };
      const noticeBySession = { ...s.noticeBySession };
      const queuedBySession = { ...s.queuedBySession };
      const queuePausedBySession = { ...s.queuePausedBySession };
      delete streamingBySession[sessionId];
      delete errorsBySession[sessionId];
      delete noticeBySession[sessionId];
      delete queuedBySession[sessionId];
      delete queuePausedBySession[sessionId];
      return {
        streamingBySession,
        errorsBySession,
        noticeBySession,
        queuedBySession,
        queuePausedBySession,
      };
    }),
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
      streamingBySession: {},
      errorsBySession: {},
      noticeBySession: {},
      mode: "ask",
      streamError: null,
      composerDraft: "",
      rewoundDraft: null,
      queuedBySession: {},
      queuePausedBySession: {},
    }),
}));
