import { formatErrorMessage } from "@/shared/errors";
import { isLLMConfigured } from "@/shared/settings";
import { useAgentStore } from "@/features/agent";
import {
  extractMentionedPaths,
  sessionsApi,
  useBtwStore,
  useSessionsStore,
} from "@/features/sessions";
import { useProjectsStore, useWorkspaceStore } from "@/features/workspace";
import { useWorkbenchUiStore } from "@/app/workbenchUiStore";
import { createStreamDeltaBatcher } from "./streamDeltaBatcher";

const btwControllers = new Map<string, AbortController>();
const btwBatcher = createStreamDeltaBatcher((sid, answerDelta, thinkingDelta) => {
  useBtwStore.getState().appendBtwDeltas(sid, answerDelta, thinkingDelta);
});

function hasConfiguredLlm(): boolean {
  const settings = useAgentStore.getState().settings;
  if (!isLLMConfigured(settings)) {
    useWorkbenchUiStore.getState().openSettings();
    useSessionsStore
      .getState()
      .setStreamError("Configure Endpoint URL, Model ID, and API Key in Settings.");
    return false;
  }
  return true;
}

export async function ensureActiveSession(): Promise<string> {
  const existing = useSessionsStore.getState().activeSession;
  if (existing) return existing.id;
  const projs = useProjectsStore.getState().projects;
  const pid = useProjectsStore.getState().activeProjectId;
  const proj = projs.find((p) => p.id === pid) ?? projs[0];
  const wp = useWorkspaceStore.getState().workspacePath;
  const sess = useSessionsStore.getState();
  const created = await sessionsApi.createSession(
    proj?.path ?? (wp || undefined),
    sess.mode,
    proj?.id,
  );
  sess.upsertSession(created);
  sess.setActiveSession(created);
  return created.id;
}

export async function runBtwQuestion(
  question: string,
  explicitMentionedPaths?: string[],
): Promise<void> {
  const cleanQ = question.trim();
  if (!cleanQ || !hasConfiguredLlm()) return;
  const sid = await ensureActiveSession();

  btwControllers.get(sid)?.abort();
  const ctrl = new AbortController();
  btwControllers.set(sid, ctrl);

  const settings = useAgentStore.getState().settings;
  const mentions = explicitMentionedPaths?.length
    ? explicitMentionedPaths
    : extractMentionedPaths(cleanQ);
  useBtwStore.getState().startBtw(sid, cleanQ);

  try {
    await sessionsApi.streamBtw(
      sid,
      { question: cleanQ, ...(mentions.length > 0 ? { mentioned_paths: mentions } : {}) },
      settings,
      ctrl.signal,
      ({ event, data }) => {
        if (event === "token" || event === "thinking") {
          btwBatcher.enqueue(sid, event, String(data.text ?? ""));
          return;
        }
        btwBatcher.flush(sid);
        useBtwStore.getState().appendBtwEvent(sid, event, data);
      },
    );
    btwBatcher.flush(sid);
    useBtwStore.getState().finishBtw(sid);
  } catch (err) {
    btwBatcher.flush(sid);
    if (err instanceof DOMException && err.name === "AbortError") {
      useBtwStore.getState().finishBtw(sid);
      return;
    }
    useBtwStore.getState().finishBtw(sid, formatErrorMessage(err, "/btw request failed."));
  } finally {
    if (btwControllers.get(sid) === ctrl) btwControllers.delete(sid);
  }
}

export function stopBtwQuestion(sessionId: string): void {
  btwBatcher.flush(sessionId);
  btwControllers.get(sessionId)?.abort();
  btwControllers.delete(sessionId);
  useBtwStore.getState().finishBtw(sessionId);
}

export function dismissBtwQuestion(sessionId: string): void {
  btwBatcher.clear(sessionId);
  btwControllers.get(sessionId)?.abort();
  btwControllers.delete(sessionId);
  useBtwStore.getState().dismissBtw(sessionId);
}

export function abortAllBtwStreams(): void {
  btwBatcher.clearAll();
  for (const ctrl of btwControllers.values()) ctrl.abort();
  btwControllers.clear();
  useBtwStore.getState().reset();
}
