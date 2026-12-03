import { ApiError } from "@/shared/http";
import { isLLMConfigured } from "@/shared/settings";
import { errMsg } from "@/shared/ui";
import { useAgentStore } from "@/features/agent";
import { artifactsApi, type ArtifactDoc, useArtifactsStore } from "@/features/artifacts";
import { useProjectsStore } from "@/features/projects";
import {
  formatOptimisticQaSummary, makeLocalUserMessage, mergeFinalSessionMessages,
  sessionsApi, useSessionsStore, type ChatMessage, type PendingInterrupt,
  type QuestionAnswer, type ResumeDecision, type Session, type StreamEvent,
} from "@/features/sessions";
import { useWorkspaceStore, workspaceApi } from "@/features/workspace";
import { useWorkbenchUiStore } from "@/app/stores/workbenchUiStore";
import { resolveSkillPins } from "./queueActions";

const MISSING_LLM_MSG = "Configure Endpoint URL, Model ID, and API Key in Settings.";
let activeAbortController: AbortController | null = null;
let manualStop = false;

export function abortActiveStream(): void {
  activeAbortController?.abort();
  activeAbortController = null;
  manualStop = false;
}

function requireConfiguredLLM(withError: boolean): boolean {
  if (isLLMConfigured(useAgentStore.getState().settings)) return true;
  useWorkbenchUiStore.getState().openSettings();
  if (withError) useSessionsStore.getState().setStreamError(MISSING_LLM_MSG);
  return false;
}

async function runSSEStream(
  kind: "message" | "resume",
  targetSessionId: string,
  wsPath: string,
  payload:
    | { content: string; mode: Session["mode"]; pinned_skills: string[] }
    | { decision: ResumeDecision; feedback: string | null; answers?: QuestionAnswer[] },
): Promise<void> {
  activeAbortController?.abort();
  const controller = new AbortController();
  activeAbortController = controller;
  manualStop = false;

  let segmentStartedAtMs = Date.now();
  let sawInterrupt = false, sawError = false, wasAborted = false;
  const toolStartedAt = new Map<string, number>();
  const existingIds = new Set(
    useSessionsStore.getState().messages.filter((m) => m.session_id === targetSessionId && !m.id.startsWith("local-")).map((m) => m.id),
  );

  useSessionsStore.getState().startStreaming(segmentStartedAtMs);
  const settings = useAgentStore.getState().settings;

  const onEvent = ({ event, data: d }: StreamEvent) => {
    if (useSessionsStore.getState().activeSession?.id !== targetSessionId) return;
    if (event === "thinking" || event === "model_step" || event === "token" || event === "tool_start" || event === "tool_end") {
      useSessionsStore.getState().applyStreamingEvent({ event, data: d }, { toolStartedAt });
      return;
    }
    if (event === "steer_applied") {
      const segElapsed = Math.max(0, Date.now() - segmentStartedAtMs);
      segmentStartedAtMs = Date.now();
      toolStartedAt.clear();
      const flushed = typeof d.flushed_assistant === "object" && d.flushed_assistant !== null ? (d.flushed_assistant as unknown as ChatMessage) : null;
      const rawUsers = Array.isArray(d.user_messages) ? (d.user_messages as unknown as ChatMessage[]) : [];
      const sess = useSessionsStore.getState();
      if (flushed?.id) { existingIds.add(flushed.id); sess.recordTurnDuration(flushed.id, segElapsed); }
      for (const u of rawUsers) if (u?.id) existingIds.add(u.id);
      const appended = [...(flushed ? [flushed] : []), ...rawUsers];
      if (appended.length > 0) sess.appendMessages(appended);
      sess.applyStreamingEvent({ event, data: d }, { nowMs: segmentStartedAtMs });
      return;
    }
    if (event === "artifact_updated") { useArtifactsStore.getState().upsertArtifact(d as unknown as ArtifactDoc); return; }
    if (event === "interrupt") {
      sawInterrupt = true;
      const pending = d as unknown as PendingInterrupt;
      const cur = useSessionsStore.getState().activeSession;
      if (cur && cur.id === targetSessionId) useSessionsStore.getState().applyActiveSession({ ...cur, status: "awaiting_approval", pending_interrupt: pending });
      if (pending.kind === "plan_review") {
        useArtifactsStore.getState().setActiveArtifactTab("implementation_plan");
        useWorkbenchUiStore.getState().setRightDrawerTab("artifacts");
      }
      return;
    }
    if (event === "diff_changed") {
      useWorkspaceStore.getState().bumpTreeRevision();
      if (wsPath) void useWorkspaceStore.getState().refreshDiff(wsPath);
      void useArtifactsStore.getState().refreshArtifacts(targetSessionId);
      return;
    }
    if (event === "error") {
      sawError = true;
      useSessionsStore.getState().setSessionQueuePaused(targetSessionId, true);
      useSessionsStore.getState().setStreamError(String(d.message ?? "Agent execution error"));
    }
  };

  try {
    if (kind === "message") {
      await sessionsApi.streamMessage(targetSessionId, payload as { content: string; mode: Session["mode"]; pinned_skills: string[] }, settings, controller.signal, onEvent);
    } else {
      await sessionsApi.streamResume(targetSessionId, payload as { decision: ResumeDecision; feedback: string | null; answers?: QuestionAnswer[] }, settings, controller.signal, onEvent);
    }
  } catch (err) {
    if (useSessionsStore.getState().activeSession?.id !== targetSessionId) return;
    if (err instanceof DOMException && err.name === "AbortError") {
      wasAborted = true;
      if (manualStop) useSessionsStore.getState().setSessionQueuePaused(targetSessionId, true);
    } else {
      sawError = true;
      useSessionsStore.getState().setSessionQueuePaused(targetSessionId, true);
      if (err instanceof ApiError && err.code === "LLM_SETTINGS_REQUIRED") useWorkbenchUiStore.getState().openSettings();
      useSessionsStore.getState().setStreamError(errMsg(err, "Streaming error"));
    }
  } finally {
    const elapsedMs = Math.max(0, Date.now() - segmentStartedAtMs);
    if (activeAbortController === controller) activeAbortController = null;
    if (useSessionsStore.getState().activeSession?.id !== targetSessionId) {
      void sessionsApi.listSessions().then((list) => useSessionsStore.getState().setSessions(list)).catch(() => undefined);
    } else {
      useSessionsStore.getState().stopStreamingState();
      useWorkspaceStore.getState().bumpTreeRevision();
      const [refreshedList, detail, artBundle, diffData] = await Promise.all([
        sessionsApi.listSessions().catch(() => null),
        sessionsApi.getSession(targetSessionId, 20).catch(() => null),
        artifactsApi.listArtifacts(targetSessionId).catch(() => null),
        wsPath ? workspaceApi.getWorkspaceDiff(wsPath).catch(() => null) : Promise.resolve(null),
      ]);
      if (refreshedList) useSessionsStore.getState().setSessions(refreshedList);
      if (useSessionsStore.getState().activeSession?.id === targetSessionId) {
        if (detail) {
          const sess = useSessionsStore.getState();
          sess.applyActiveSession(detail.session);
          const persisted = [...detail.messages].reverse().find((m) => m.role === "assistant" && !existingIds.has(m.id));
          if (persisted) sess.recordTurnDuration(persisted.id, elapsedMs);
          const { merged, preservedOlderCount } = mergeFinalSessionMessages(sess.messages, targetSessionId, detail.messages);
          sess.setMessages(merged);
          if (preservedOlderCount === 0) sess.setHasMoreMessages(Boolean(detail.has_more_messages));
        }
        if (artBundle) useArtifactsStore.getState().setArtifacts(artBundle);
        if (diffData) useWorkspaceStore.getState().setDiff(diffData);
        const sessState = useSessionsStore.getState();
        if (!wasAborted && !sawError && !sawInterrupt && detail?.session.status === "idle" && !sessState.queuePausedBySession[targetSessionId]) {
          const nextItem = (sessState.queuedBySession[targetSessionId] ?? [])[0];
          if (nextItem) {
            sessState.updateSessionQueue(targetSessionId, (p) => p.slice(1));
            void dispatchTurnForSession(detail.session, nextItem.content, nextItem.pinnedSkills);
          }
        }
      }
    }
  }
}

export async function dispatchTurnForSession(targetSession: Session, rawContent: string, explicitPinnedSkills?: string[]): Promise<void> {
  const trimmed = rawContent.trim();
  const sess = useSessionsStore.getState();
  if (!trimmed || sess.isStreaming || !requireConfiguredLLM(true)) return;
  const { cleanedContent, effectivePins } = resolveSkillPins(trimmed, explicitPinnedSkills);
  sess.appendMessages([makeLocalUserMessage(targetSession.id, trimmed)]);
  await runSSEStream("message", targetSession.id, targetSession.workspace_path, {
    content: cleanedContent, mode: sess.mode, pinned_skills: effectivePins,
  });
}

export async function sendMessage(content: string, explicitPinnedSkills?: string[]): Promise<void> {
  const trimmed = content.trim();
  const sess = useSessionsStore.getState();
  if (!trimmed || sess.isStreaming || !requireConfiguredLLM(true)) return;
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
  await dispatchTurnForSession(target, trimmed, explicitPinnedSkills);
}

export function stopStream(): void {
  const sid = useSessionsStore.getState().activeSession?.id;
  if (sid) useSessionsStore.getState().setSessionQueuePaused(sid, true);
  manualStop = true;
  activeAbortController?.abort();
}

export async function resumeInterrupt(decision: ResumeDecision, feedback?: string, answers?: QuestionAnswer[]): Promise<void> {
  const sess = useSessionsStore.getState();
  const cur = sess.activeSession;
  if (!cur || sess.isStreaming || !requireConfiguredLLM(false)) return;
  const pending = cur.pending_interrupt;
  if (pending?.kind === "user_question" && (decision === "answer" || decision === "skip")) {
    sess.appendMessages([makeLocalUserMessage(cur.id, formatOptimisticQaSummary(pending.questions ?? [], decision, answers ?? []))]);
  }
  sess.applyActiveSession({ ...cur, status: "running", pending_interrupt: null });
  await runSSEStream("resume", cur.id, cur.workspace_path, {
    decision, feedback: feedback ?? null, ...(answers && answers.length > 0 ? { answers } : {}),
  });
  const after = useSessionsStore.getState().activeSession;
  if (after?.id === cur.id && after.status === "running" && pending) useSessionsStore.getState().applyActiveSession(cur);
}
