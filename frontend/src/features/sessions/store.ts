import { create } from "zustand";
import {
  applyStreamDeltas,
  applyStreamEvent,
  createInitialStreamingState,
  mergeMessagePage,
} from "./streamReducer";
import {
  clearNoticeMap,
  omitSessionKey,
  pruneDurationsForMessages,
  pruneRecordByIds,
  sortSessions,
  syncActiveSessionFields,
} from "./storeHelpers";
import type {
  ChatMessage,
  QueuedPrompt,
  RunMode,
  Session,
  SessionAttentionKind,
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
  unreadAttentionBySession: Record<string, SessionAttentionKind>;

  setSessions: (sessions: Session[]) => void;
  upsertSession: (session: Session) => void;
  setSessionStatus: (
    sessionId: string,
    status: Session["status"],
    pendingInterrupt?: Session["pending_interrupt"],
  ) => void;
  markSessionAttention: (sessionId: string, kind: SessionAttentionKind) => void;
  clearSessionAttention: (sessionId: string) => void;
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
  appendSessionDeltas: (sessionId: string, contentDelta: string, thinkingDelta: string) => void;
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
  mode: "approve",
  streamError: null,
  composerDraft: "",
  rewoundDraft: null,
  queuedBySession: {},
  queuePausedBySession: {},
  unreadAttentionBySession: {},

  setSessions: (sessions) =>
    set((s) => {
      const validIds = new Set(sessions.map((item) => item.id));
      for (const activeId of Object.keys(s.streamingBySession)) validIds.add(activeId);
      return {
        sessions: sortSessions(
          sessions.map((item) =>
            s.streamingBySession[item.id] && item.status !== "running"
              ? { ...item, status: "running" as const }
              : item,
          ),
        ),
        errorsBySession: pruneRecordByIds(s.errorsBySession, validIds),
        noticeBySession: pruneRecordByIds(s.noticeBySession, validIds),
        queuedBySession: pruneRecordByIds(s.queuedBySession, validIds),
        queuePausedBySession: pruneRecordByIds(s.queuePausedBySession, validIds),
        unreadAttentionBySession: pruneRecordByIds(s.unreadAttentionBySession, validIds),
      };
    }),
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
  markSessionAttention: (sessionId, kind) =>
    set((s) => ({
      unreadAttentionBySession: { ...s.unreadAttentionBySession, [sessionId]: kind },
    })),
  clearSessionAttention: (sessionId) =>
    set((s) => ({
      unreadAttentionBySession: omitSessionKey(s.unreadAttentionBySession, sessionId),
    })),
  setActiveSession: (session) =>
    set((s) =>
      syncActiveSessionFields(
        s.streamingBySession,
        s.errorsBySession,
        s.unreadAttentionBySession,
        session,
      ),
    ),
  applyActiveSession: (updated) =>
    set((s) => {
      const synced = syncActiveSessionFields(
        s.streamingBySession,
        s.errorsBySession,
        s.unreadAttentionBySession,
        updated,
      );
      const effective = synced.activeSession ?? updated;
      return {
        ...synced,
        sessions: sortSessions(
          s.sessions.map((item) => (item.id === updated.id ? effective : item)),
        ),
      };
    }),
  setMessages: (messages) =>
    set((s) => {
      const nextDurations = pruneDurationsForMessages(s.turnDurationsMs, messages);
      return nextDurations === s.turnDurationsMs
        ? { messages }
        : { messages, turnDurationsMs: nextDurations };
    }),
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
      const nextErrs = omitSessionKey(s.errorsBySession, sessionId);
      const nextNotices = clearNoticeMap(s.noticeBySession, sessionId);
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
  appendSessionDeltas: (sessionId, contentDelta, thinkingDelta) =>
    set((s) => {
      const entry = s.streamingBySession[sessionId];
      if (!entry || (!contentDelta && !thinkingDelta)) return s;
      const nextDraft =
        applyStreamDeltas(entry.streamingAssistant, contentDelta, thinkingDelta) ??
        entry.streamingAssistant;
      if (nextDraft === entry.streamingAssistant) return s;
      const nextEntry: SessionStreamEntry = { ...entry, streamingAssistant: nextDraft };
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
      errorsBySession:
        error === null
          ? omitSessionKey(s.errorsBySession, sessionId)
          : { ...s.errorsBySession, [sessionId]: error },
      ...(s.activeSession?.id === sessionId ? { streamError: error } : {}),
    })),
  setSessionNotice: (sessionId, notice) =>
    set((s) => ({
      noticeBySession: { ...s.noticeBySession, [sessionId]: notice },
    })),
  clearSessionNotice: (sessionId) =>
    set((s) => ({
      noticeBySession: clearNoticeMap(s.noticeBySession, sessionId),
    })),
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
        ? {
            errorsBySession:
              streamError === null
                ? omitSessionKey(s.errorsBySession, s.activeSession.id)
                : { ...s.errorsBySession, [s.activeSession.id]: streamError },
          }
        : {}),
    })),
  setComposerDraft: (composerDraft) => set({ composerDraft }),
  setRewoundDraft: (rewoundDraft) => set({ rewoundDraft }),
  updateSessionQueue: (sessionId, updater) =>
    set((s) => {
      const nextList = updater(s.queuedBySession[sessionId] ?? []);
      return {
        queuedBySession:
          nextList.length === 0
            ? omitSessionKey(s.queuedBySession, sessionId)
            : { ...s.queuedBySession, [sessionId]: nextList },
      };
    }),
  setSessionQueuePaused: (sessionId, paused) =>
    set((s) => ({
      queuePausedBySession: paused
        ? { ...s.queuePausedBySession, [sessionId]: true }
        : omitSessionKey(s.queuePausedBySession, sessionId),
    })),
  evictSession: (sessionId) =>
    set((s) => ({
      streamingBySession: omitSessionKey(s.streamingBySession, sessionId),
      errorsBySession: omitSessionKey(s.errorsBySession, sessionId),
      noticeBySession: clearNoticeMap(s.noticeBySession, sessionId),
      queuedBySession: omitSessionKey(s.queuedBySession, sessionId),
      queuePausedBySession: omitSessionKey(s.queuePausedBySession, sessionId),
      unreadAttentionBySession: omitSessionKey(s.unreadAttentionBySession, sessionId),
    })),
  resetActiveView: () => set({ activeSession: null, messages: [], turnDurationsMs: {}, streamingAssistant: null, isStreaming: false, isCompacting: false, streamError: null, hasMoreMessages: false, isLoadingOlderMessages: false, composerDraft: "", rewoundDraft: null }),
  reset: () => set({ sessions: [], activeSession: null, messages: [], turnDurationsMs: {}, hasMoreMessages: false, isLoadingOlderMessages: false, streamingAssistant: null, isStreaming: false, isCompacting: false, streamingBySession: {}, errorsBySession: {}, noticeBySession: {}, mode: "approve", streamError: null, composerDraft: "", rewoundDraft: null, queuedBySession: {}, queuePausedBySession: {}, unreadAttentionBySession: {} }),
}));
