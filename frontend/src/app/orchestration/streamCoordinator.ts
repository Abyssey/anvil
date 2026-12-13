import { ApiError } from "@/shared/http";
import { isLLMConfigured } from "@/shared/settings";
import { formatErrorMessage } from "@/shared/errors";
import { useAgentStore } from "@/features/agent";
import { artifactsApi, type ArtifactDoc, useArtifactsStore } from "@/features/agent";
import { useProjectsStore } from "@/features/workspace";
import {
  extractMentionedPaths,
  formatOptimisticQaSummary, makeLocalUserMessage, mergeFinalSessionMessages,
  parseLeadingSkillMentions, resolveSessionRunMode, sessionsApi, useSessionsStore, type ChatMessage,
  type MessageAttachment, type PendingInterrupt, type QuestionAnswer, type ResumeDecision,
  type RunMode, type Session, type StreamEvent,
} from "@/features/sessions";
import { useSkillsStore } from "@/features/skills";
import { useWorkspaceStore, workspaceApi } from "@/features/workspace";
import { useWorkbenchUiStore } from "@/app/workbenchUiStore";
import { notifySessionRunOutcome, setAttentionSelectHandler } from "./sessionAttention";
import { createStreamDeltaBatcher } from "./streamDeltaBatcher";

export { setAttentionSelectHandler };

const MISSING_LLM_MSG = "Configure Endpoint URL, Model ID, and API Key in Settings.";
const controllersBySession = new Map<string, AbortController>();
const streamPromisesBySession = new Map<string, Promise<void>>();
const manualStopBySession = new Set<string>();
const deletingSessions = new Set<string>();
const deltaBatcher = createStreamDeltaBatcher((sid, tokenDelta, thinkingDelta) => {
  useSessionsStore.getState().appendSessionDeltas(sid, tokenDelta, thinkingDelta);
});

export function flushSessionDeltas(sessionId: string): void {
  deltaBatcher.flush(sessionId);
}

export async function abortSessionStream(
  sessionId: string,
  options?: { forDelete?: boolean },
): Promise<void> {
  const ctrl = controllersBySession.get(sessionId);
  const inflight = streamPromisesBySession.get(sessionId);
  if (ctrl) {
    if (options?.forDelete) deletingSessions.add(sessionId);
    manualStopBySession.add(sessionId);
    ctrl.abort();
    controllersBySession.delete(sessionId);
  }
  deltaBatcher.clear(sessionId);
  if (inflight) await inflight.catch(() => undefined);
  deletingSessions.delete(sessionId);
  manualStopBySession.delete(sessionId);
}

export function abortActiveStream(): void {
  const sid = useSessionsStore.getState().activeSession?.id;
  if (sid) void abortSessionStream(sid);
}

export function abortAllStreams(): void {
  deltaBatcher.clearAll();
  for (const sid of Array.from(controllersBySession.keys())) {
    deletingSessions.add(sid);
    manualStopBySession.add(sid);
    controllersBySession.get(sid)?.abort();
  }
  controllersBySession.clear();
  streamPromisesBySession.clear();
  manualStopBySession.clear();
}

function ensureLLMConfigured(): boolean {
  if (isLLMConfigured(useAgentStore.getState().settings)) return true;
  useWorkbenchUiStore.getState().openSettings();
  return false;
}
function ensureLLMConfiguredWithNotice(): boolean {
  if (ensureLLMConfigured()) return true;
  useSessionsStore.getState().setStreamError(MISSING_LLM_MSG);
  return false;
}
interface RunSSEStreamParams {
  kind: "message" | "resume";
  targetSessionId: string;
  workspacePath: string;
  payload:
    | { content: string; mode: RunMode; pinned_skills: string[]; attachment_ids?: string[]; mentioned_paths?: string[]; review_source_session_id?: string | null }
    | { decision: ResumeDecision; feedback: string | null; answers?: QuestionAnswer[] };
  localMessages?: readonly ChatMessage[];
}

async function runSSEStream({
  kind,
  targetSessionId,
  workspacePath: wsPath,
  payload,
  localMessages = [],
}: RunSSEStreamParams): Promise<void> {
  if (controllersBySession.has(targetSessionId)) return;
  const controller = new AbortController();
  controllersBySession.set(targetSessionId, controller);
  manualStopBySession.delete(targetSessionId);

  let segmentStartedAtMs = Date.now();
  let sawInterrupt = false, sawError = false, wasAborted = false;
  const toolStartedAt = new Map<string, number>();
  const isCurrentlyActive = () => useSessionsStore.getState().activeSession?.id === targetSessionId;
  const existingIds = new Set(
    isCurrentlyActive()
      ? useSessionsStore.getState().messages.filter((m) => m.session_id === targetSessionId && !m.id.startsWith("local-")).map((m) => m.id)
      : [],
  );

  useSessionsStore.getState().startSessionStreaming(targetSessionId, segmentStartedAtMs, localMessages);
  const settings = useAgentStore.getState().settings;

  const onEvent = ({ event, data: d }: StreamEvent) => {
    if (event === "token" || event === "thinking") {
      deltaBatcher.enqueue(targetSessionId, event, String(d.text ?? ""));
      return;
    }
    deltaBatcher.flush(targetSessionId);
    const sess = useSessionsStore.getState();
    const isActive = sess.activeSession?.id === targetSessionId;
    if (event === "model_step" || event === "tool_start" || event === "tool_end") {
      sess.applySessionStreamingEvent(targetSessionId, { event, data: d }, { toolStartedAt });
      return;
    }
    if (event === "steer_applied") {
      const segElapsed = Math.max(0, Date.now() - segmentStartedAtMs);
      segmentStartedAtMs = Date.now();
      toolStartedAt.clear();
      const flushed = typeof d.flushed_assistant === "object" && d.flushed_assistant !== null ? (d.flushed_assistant as unknown as ChatMessage) : null;
      const rawUsers = Array.isArray(d.user_messages) ? (d.user_messages as unknown as ChatMessage[]) : [];
      if (isActive) {
        if (flushed?.id) { existingIds.add(flushed.id); sess.recordTurnDuration(flushed.id, segElapsed); }
        for (const u of rawUsers) if (u?.id) existingIds.add(u.id);
        const appended = [...(flushed ? [flushed] : []), ...rawUsers];
        if (appended.length > 0) sess.appendMessages(appended);
      }
      sess.applySessionStreamingEvent(targetSessionId, { event, data: d }, { nowMs: segmentStartedAtMs });
      return;
    }
    if (event === "artifact_updated") {
      if (isActive) useArtifactsStore.getState().upsertArtifact(d as unknown as ArtifactDoc);
      return;
    }
    if (event === "interrupt") {
      sawInterrupt = true;
      const pending = d as unknown as PendingInterrupt;
      sess.setSessionStatus(targetSessionId, "awaiting_approval", pending);
      if (!isActive) {
        sess.markSessionAttention(targetSessionId, "awaiting_approval");
      } else if (pending.kind === "plan_review") {
        void useArtifactsStore.getState().refreshArtifacts(targetSessionId);
        useArtifactsStore.getState().setActiveArtifactTab("implementation_plan");
        useWorkbenchUiStore.getState().setRightDrawerTab("artifacts");
      }
      return;
    }
    if (event === "diff_changed") {
      if (isActive) {
        useWorkspaceStore.getState().bumpTreeRevision();
        if (wsPath) void useWorkspaceStore.getState().refreshDiff(wsPath);
        void useArtifactsStore.getState().refreshArtifacts(targetSessionId);
      }
      return;
    }
    if (event === "workspace_busy") {
      sess.setSessionNotice(targetSessionId, {
        kind: "workspace_busy",
        blocking_session_id:
          typeof d.blocking_session_id === "string" ? d.blocking_session_id : undefined,
        workspace_path: typeof d.workspace_path === "string" ? d.workspace_path : undefined,
      });
      return;
    }
    if (event === "error") {
      sawError = true;
      sess.setSessionQueuePaused(targetSessionId, true);
      sess.setSessionStreamError(targetSessionId, String(d.message ?? "Agent execution error"));
    }
  };

  let taskPromise!: Promise<void>;
  taskPromise = (async () => {
    try {
      if (kind === "message") {
        await sessionsApi.streamMessage(targetSessionId, payload as Extract<RunSSEStreamParams["payload"], { content: string }>, settings, controller.signal, onEvent);
      } else {
        await sessionsApi.streamResume(targetSessionId, payload as { decision: ResumeDecision; feedback: string | null; answers?: QuestionAnswer[] }, settings, controller.signal, onEvent);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        wasAborted = true;
        if (manualStopBySession.has(targetSessionId)) {
          useSessionsStore.getState().setSessionQueuePaused(targetSessionId, true);
        }
      } else {
        sawError = true;
        useSessionsStore.getState().setSessionQueuePaused(targetSessionId, true);
        if (err instanceof ApiError && err.code === "LLM_SETTINGS_REQUIRED" && isCurrentlyActive()) {
          useWorkbenchUiStore.getState().openSettings();
        }
        useSessionsStore.getState().setSessionStreamError(targetSessionId, formatErrorMessage(err, "Streaming error"));
      }
    } finally {
      deltaBatcher.flush(targetSessionId);
      const elapsedMs = Math.max(0, Date.now() - segmentStartedAtMs);
      if (controllersBySession.get(targetSessionId) === controller) controllersBySession.delete(targetSessionId);
      manualStopBySession.delete(targetSessionId);
      const wasDeleting = deletingSessions.delete(targetSessionId);
      const skipRefresh = wasAborted && wasDeleting;
      const finalStatus: Session["status"] = sawInterrupt ? "awaiting_approval" : sawError ? "error" : "idle";
      useSessionsStore.getState().stopSessionStreamingState(targetSessionId, finalStatus);

      if (!skipRefresh) {
        notifySessionRunOutcome({ sessionId: targetSessionId, isCurrentlyActive: isCurrentlyActive(), sawInterrupt, sawError, wasAborted });

        const advanceQueueIfIdle = (sessionObj: Session | undefined, modeToUse: RunMode) => {
          const sessState = useSessionsStore.getState();
          if (wasAborted || sawError || sawInterrupt || sessionObj?.status !== "idle" || sessState.queuePausedBySession[targetSessionId]) return;
          const nextItem = (sessState.queuedBySession[targetSessionId] ?? [])[0];
          if (!nextItem) return;
          sessState.updateSessionQueue(targetSessionId, (p) => p.slice(1));
          void dispatchTurnForSession(sessionObj, nextItem.content, nextItem.pinnedSkills, modeToUse);
        };

        if (!isCurrentlyActive()) {
          const [refreshedList, detail] = await Promise.all([
            sessionsApi.listSessions().catch(() => null),
            sessionsApi.getSession(targetSessionId, 5).catch(() => null),
          ]);
          if (refreshedList) useSessionsStore.getState().setSessions(refreshedList);
          if (detail) {
            const m = resolveSessionRunMode(detail.session.mode, detail.session.mode);
            advanceQueueIfIdle(detail.session, m);
          }
        } else {
          useWorkspaceStore.getState().bumpTreeRevision();
          const [refreshedList, detail, artBundle, diffData] = await Promise.all([
            sessionsApi.listSessions().catch(() => null),
            sessionsApi.getSession(targetSessionId, 20).catch(() => null),
            artifactsApi.listArtifacts(targetSessionId).catch(() => null),
            wsPath ? workspaceApi.getWorkspaceDiff(wsPath).catch(() => null) : Promise.resolve(null),
          ]);
          if (refreshedList) useSessionsStore.getState().setSessions(refreshedList);
          if (isCurrentlyActive()) {
            const sess = useSessionsStore.getState();
            let resolvedMode = sess.mode;
            if (detail) {
              resolvedMode = resolveSessionRunMode(detail.session.mode, sess.mode);
              if (detail.session.mode === "plan" && !detail.session.pending_interrupt) {
                void sessionsApi.updateSession(targetSessionId, { mode: resolvedMode }).catch(() => undefined);
              }
              sess.applyActiveSession({ ...detail.session, mode: resolvedMode });
              sess.setMode(resolvedMode);
              const persisted = [...detail.messages].reverse().find((m) => m.role === "assistant" && !existingIds.has(m.id));
              if (persisted) sess.recordTurnDuration(persisted.id, elapsedMs);
              const { merged, preservedOlderCount } = mergeFinalSessionMessages(sess.messages, targetSessionId, detail.messages);
              sess.setMessages(merged);
              if (preservedOlderCount === 0) sess.setHasMoreMessages(Boolean(detail.has_more_messages));
            }
            if (artBundle) useArtifactsStore.getState().setArtifacts(artBundle);
            if (diffData) useWorkspaceStore.getState().setDiff(diffData);
            advanceQueueIfIdle(detail?.session, resolvedMode);
          }
        }
      }
      if (streamPromisesBySession.get(targetSessionId) === taskPromise) streamPromisesBySession.delete(targetSessionId);
    }
  })();

  streamPromisesBySession.set(targetSessionId, taskPromise);
  await taskPromise;
}

export function resolveSkillPins(trimmed: string, explicitPins?: string[]) {
  const skills = useSkillsStore.getState();
  const names = skills.installedSkills
    .filter((s) => s.enabled !== false)
    .map((s) => s.name);
  const { cleanedContent, mentionedSkills } = parseLeadingSkillMentions(trimmed, names);
  const effectivePins = Array.from(new Set([...(explicitPins ?? []), ...mentionedSkills]));
  return { cleanedContent, effectivePins };
}

export interface SendMessageOptions {
  attachments?: MessageAttachment[];
  mentionedPaths?: string[];
  reviewSourceSessionId?: string | null;
  explicitMode?: RunMode;
}

export async function dispatchTurnForSession(
  targetSession: Session, rawContent: string, explicitPinnedSkills?: string[],
  explicitMode?: RunMode, options?: SendMessageOptions,
): Promise<void> {
  const trimmed = rawContent.trim();
  const attachments = options?.attachments ?? [];
  const sess = useSessionsStore.getState();
  const alreadyRunning = Boolean(sess.streamingBySession[targetSession.id]) || (sess.activeSession?.id === targetSession.id && sess.isStreaming);
  if ((!trimmed && attachments.length === 0) || alreadyRunning || !ensureLLMConfiguredWithNotice()) return;
  const { cleanedContent, effectivePins } = resolveSkillPins(trimmed, explicitPinnedSkills);
  const mentionedPaths = options?.mentionedPaths?.length ? options.mentionedPaths : extractMentionedPaths(trimmed);
  const attachmentIds = attachments.map((a) => a.id);
  const modeToRun = explicitMode ?? (sess.activeSession?.id === targetSession.id ? sess.mode : targetSession.mode);
  const localMsg = makeLocalUserMessage(targetSession.id, trimmed, {
    attachments, mentioned_paths: mentionedPaths, review_source_session_id: options?.reviewSourceSessionId ?? null,
  });
  await runSSEStream({
    kind: "message",
    targetSessionId: targetSession.id,
    workspacePath: targetSession.workspace_path,
    payload: {
      content: cleanedContent, mode: modeToRun, pinned_skills: effectivePins,
      ...(attachmentIds.length > 0 ? { attachment_ids: attachmentIds } : {}),
      ...(mentionedPaths.length > 0 ? { mentioned_paths: mentionedPaths } : {}),
      ...(options?.reviewSourceSessionId ? { review_source_session_id: options.reviewSourceSessionId } : {}),
    },
    localMessages: [localMsg],
  });
}

export async function sendMessage(
  content: string, explicitPinnedSkills?: string[], options?: SendMessageOptions,
): Promise<void> {
  const trimmed = content.trim();
  const attachments = options?.attachments ?? [];
  const sess = useSessionsStore.getState();
  if ((!trimmed && attachments.length === 0) || sess.isStreaming || !ensureLLMConfiguredWithNotice()) return;
  let target = sess.activeSession;
  if (!target) {
    const projs = useProjectsStore.getState().projects;
    const pid = useProjectsStore.getState().activeProjectId;
    const proj = projs.find((p) => p.id === pid) ?? projs[0];
    const wp = useWorkspaceStore.getState().workspacePath;
    target = await sessionsApi.createSession(proj?.path ?? (wp || undefined), sess.mode, proj?.id);
    sess.setActiveSession(target);
    sess.upsertSession(target);
  }
  await dispatchTurnForSession(target, trimmed, explicitPinnedSkills, options?.explicitMode ?? sess.mode, options);
}

export function stopStream(sessionId?: string): void {
  const sid = sessionId ?? useSessionsStore.getState().activeSession?.id;
  if (!sid) return;
  useSessionsStore.getState().setSessionQueuePaused(sid, true);
  const ctrl = controllersBySession.get(sid);
  if (!ctrl) return;
  manualStopBySession.add(sid);
  ctrl.abort();
}

export async function resumeInterrupt(decision: ResumeDecision, feedback?: string, answers?: QuestionAnswer[]): Promise<void> {
  const sess = useSessionsStore.getState();
  const cur = sess.activeSession;
  if (!cur || sess.isStreaming || Boolean(sess.streamingBySession[cur.id]) || !ensureLLMConfigured()) return;
  const pending = cur.pending_interrupt;
  const optimistic =
    pending?.kind === "user_question" && (decision === "answer" || decision === "skip")
      ? [makeLocalUserMessage(cur.id, formatOptimisticQaSummary(pending.questions ?? [], decision, answers ?? []))]
      : [];
  if (decision === "approve_session") {
    sess.setMode("auto");
    sess.applyActiveSession({ ...cur, mode: "auto", status: "running", pending_interrupt: null });
  } else {
    sess.applyActiveSession({ ...cur, status: "running", pending_interrupt: null });
  }
  await runSSEStream({
    kind: "resume",
    targetSessionId: cur.id,
    workspacePath: cur.workspace_path,
    payload: {
      decision,
      feedback: feedback ?? null,
      ...(answers && answers.length > 0 ? { answers } : {}),
    },
    localMessages: optimistic,
  });
  const after = useSessionsStore.getState().activeSession;
  if (after?.id === cur.id && after.status === "running" && !useSessionsStore.getState().streamingBySession[cur.id] && pending) {
    useSessionsStore.getState().applyActiveSession(cur);
    useSessionsStore.getState().setMode(cur.mode);
  }
}
