import type {
  RunMode,
  Session,
  SessionAttentionKind,
  SessionNotice,
  SessionStreamEntry,
  StreamingAssistantDraft,
} from "./types";

export function resolveSessionRunMode(
  serverMode: RunMode,
  fallbackUiMode: RunMode = "approve",
): RunMode {
  if (serverMode === "plan") {
    return fallbackUiMode === "auto" ? "auto" : "approve";
  }
  return serverMode;
}

export const sortSessions = (items: Session[]): Session[] =>
  [...items].sort((a, b) => {
    const pinDiff = Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned));
    if (pinDiff !== 0) return pinDiff;
    const tb = Date.parse(b.updated_at);
    const ta = Date.parse(a.updated_at);
    return Number.isFinite(tb) && Number.isFinite(ta) ? tb - ta : 0;
  });

export function syncActiveSessionFields(
  streamingBySession: Record<string, SessionStreamEntry>,
  errorsBySession: Record<string, string | null>,
  unreadAttentionBySession: Record<string, SessionAttentionKind>,
  session: Session | null,
): {
  activeSession: Session | null;
  isStreaming: boolean;
  streamingAssistant: StreamingAssistantDraft | null;
  streamError: string | null;
  unreadAttentionBySession: Record<string, SessionAttentionKind>;
} {
  const activeRun = session ? streamingBySession[session.id] : undefined;
  const err = session ? (errorsBySession[session.id] ?? null) : null;
  const normalized =
    session && activeRun && session.status !== "running"
      ? { ...session, status: "running" as const }
      : session;
  let nextUnread = unreadAttentionBySession;
  if (session && session.id in unreadAttentionBySession) {
    nextUnread = { ...unreadAttentionBySession };
    delete nextUnread[session.id];
  }
  return {
    activeSession: normalized,
    isStreaming: Boolean(activeRun),
    streamingAssistant: activeRun?.streamingAssistant ?? null,
    streamError: err,
    unreadAttentionBySession: nextUnread,
  };
}

export function omitSessionKey<T>(map: Record<string, T>, sessionId: string): Record<string, T> {
  if (!(sessionId in map)) return map;
  const next = { ...map };
  delete next[sessionId];
  return next;
}

export function clearNoticeMap(
  map: Record<string, SessionNotice | null>,
  sessionId: string,
): Record<string, SessionNotice | null> {
  if (!(sessionId in map)) return map;
  const next = { ...map };
  delete next[sessionId];
  return next;
}

export function pruneRecordByIds<T>(
  map: Record<string, T>,
  validIds: ReadonlySet<string>,
): Record<string, T> {
  let changed = false;
  const next: Record<string, T> = {};
  for (const [k, v] of Object.entries(map)) {
    if (validIds.has(k)) next[k] = v;
    else changed = true;
  }
  return changed ? next : map;
}

export function pruneDurationsForMessages(
  durations: Record<string, number>,
  messages: readonly { id: string }[],
): Record<string, number> {
  const keys = Object.keys(durations);
  if (keys.length === 0) return durations;
  if (messages.length === 0) return {};
  return pruneRecordByIds(durations, new Set(messages.map((m) => m.id)));
}
