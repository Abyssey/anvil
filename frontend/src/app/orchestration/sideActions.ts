import { formatErrorMessage } from "@/shared/errors";
import { isLLMConfigured } from "@/shared/settings";
import { useAgentStore } from "@/features/agent";
import { sessionsApi, useSessionsStore, type MessageAttachment } from "@/features/sessions";
import { useWorkspaceStore, workspaceApi } from "@/features/workspace";
import { useWorkbenchUiStore } from "@/app/workbenchUiStore";
import {
  abortAllBtwStreams,
  dismissBtwQuestion,
  ensureActiveSession,
  runBtwQuestion,
  stopBtwQuestion,
} from "./btwCoordinator";
import { loadSessionDetail, resetActiveSessionView } from "./sessionLifecycle";
import { dispatchTurnForSession } from "./streamCoordinator";

export {
  abortAllBtwStreams,
  dismissBtwQuestion,
  ensureActiveSession,
  runBtwQuestion,
  stopBtwQuestion,
};

export async function uploadSessionImageAttachment(
  file: File,
  signal?: AbortSignal,
): Promise<MessageAttachment> {
  const sid = await ensureActiveSession();
  return sessionsApi.uploadAttachment(sid, file, signal);
}

export async function forkSessionAt(
  upToMessageId?: string,
  title?: string,
): Promise<void> {
  const sess = useSessionsStore.getState();
  const cur = sess.activeSession;
  if (!cur) return;
  sess.setStreamError(null);
  try {
    const res = await sessionsApi.forkSession(cur.id, {
      ...(upToMessageId ? { up_to_message_id: upToMessageId } : {}),
      ...(title?.trim() ? { title: title.trim() } : {}),
    });
    resetActiveSessionView();
    sess.upsertSession(res.session);
    await loadSessionDetail(res.session.id);
    useWorkbenchUiStore.getState().setWorkspaceView("chat");
  } catch (err) {
    useSessionsStore.getState().setStreamError(formatErrorMessage(err, "Failed to fork session."));
    throw err;
  }
}

export async function startFreshReviewSession(focus?: string): Promise<void> {
  const sess = useSessionsStore.getState();
  const cur = sess.activeSession;
  if (!cur) return;
  if (!isLLMConfigured(useAgentStore.getState().settings)) {
    useWorkbenchUiStore.getState().openSettings();
    sess.setStreamError("Configure Endpoint URL, Model ID, and API Key in Settings.");
    return;
  }
  sess.setStreamError(null);
  try {
    const res = await sessionsApi.createReviewSession(cur.id, focus);
    resetActiveSessionView();
    sess.upsertSession(res.session);
    await loadSessionDetail(res.session.id);
    useWorkbenchUiStore.getState().setWorkspaceView("chat");
    await dispatchTurnForSession(res.session, res.review_prompt, [], "ask", {
      reviewSourceSessionId: res.source_session_id,
    });
  } catch (err) {
    useSessionsStore
      .getState()
      .setStreamError(formatErrorMessage(err, "Failed to create code review session."));
  }
}

export async function sendReviewFeedbackToSource(
  sourceSessionId: string,
  reviewContent: string,
): Promise<void> {
  const sess = useSessionsStore.getState();
  if (!sess.sessions.some((s) => s.id === sourceSessionId)) {
    sess.setStreamError("Original session not found.");
    return;
  }
  resetActiveSessionView();
  await loadSessionDetail(sourceSessionId);
  useWorkbenchUiStore.getState().setWorkspaceView("chat");
  const prompt = `Review the code review findings and apply the necessary fixes:\n\n${reviewContent.trim()}`;
  useSessionsStore.getState().setComposerDraft(prompt);
}

export async function openWorkspaceFilePreview(relPath: string): Promise<void> {
  const wp = useWorkspaceStore.getState().workspacePath;
  if (!wp) return;
  const clean = relPath.trim().replace(/^\/+/, "");
  if (!clean) return;
  try {
    await workspaceApi.validateWorkspace(wp);
  } catch {
    return;
  }
  useWorkspaceStore.getState().setFileFocus({ path: clean, seq: Date.now() });
  useWorkbenchUiStore.getState().setRightDrawerTab("files");
}
