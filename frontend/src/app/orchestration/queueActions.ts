import { ApiError } from "@/shared/http";
import { errMsg } from "@/shared/ui";
import { makeQueuedPrompt, parseLeadingSkillMentions, sessionsApi, useSessionsStore } from "@/features/sessions";
import { useSkillsStore } from "@/features/skills";
import { dispatchTurnForSession, sendMessage } from "./streamCoordinator";

export function resolveSkillPins(trimmed: string, explicitPins?: string[]) {
  const skills = useSkillsStore.getState();
  const names = skills.installedSkills.map((s) => s.name);
  const { cleanedContent, mentionedSkills } = parseLeadingSkillMentions(trimmed, names);
  const effectivePins = Array.from(new Set([...(explicitPins ?? skills.pinnedSkills), ...mentionedSkills]));
  if (explicitPins === undefined && skills.pinnedSkills.length > 0) skills.clearPinnedSkills();
  return { cleanedContent, effectivePins };
}

export async function enqueueMessage(content: string): Promise<void> {
  const trimmed = content.trim();
  if (!trimmed) return;
  const sess = useSessionsStore.getState();
  const cur = sess.activeSession;
  if (!sess.isStreaming || !cur) { await sendMessage(trimmed); return; }
  const { effectivePins } = resolveSkillPins(trimmed);
  sess.setSessionQueuePaused(cur.id, false);
  sess.updateSessionQueue(cur.id, (p) => [...p, makeQueuedPrompt(trimmed, effectivePins)]);
}

export async function steerMessage(content: string, explicitPinnedSkills?: string[]): Promise<void> {
  const trimmed = content.trim();
  if (!trimmed) return;
  const sess = useSessionsStore.getState();
  const cur = sess.activeSession;
  const { cleanedContent, effectivePins } = resolveSkillPins(trimmed, explicitPinnedSkills);
  if (!cur || !sess.isStreaming) { await sendMessage(trimmed, effectivePins); return; }
  try {
    await sessionsApi.steerSession(cur.id, { content: cleanedContent, pinned_skills: effectivePins });
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      if (useSessionsStore.getState().isStreaming && cur) {
        sess.setSessionQueuePaused(cur.id, false);
        sess.updateSessionQueue(cur.id, (p) => [makeQueuedPrompt(trimmed, effectivePins), ...p]);
      } else {
        await sendMessage(trimmed, effectivePins);
      }
      return;
    }
    useSessionsStore.getState().setStreamError(errMsg(err, "Failed to steer active session"));
  }
}

function popQueuedItem(queueId: string) {
  const sess = useSessionsStore.getState();
  const session = sess.activeSession;
  const item = session ? (sess.queuedBySession[session.id] ?? []).find((q) => q.id === queueId) : undefined;
  if (!session || !item) return null;
  sess.updateSessionQueue(session.id, (p) => p.filter((q) => q.id !== queueId));
  return { session, item };
}

export async function steerQueuedMessage(queueId: string): Promise<void> {
  const popped = popQueuedItem(queueId);
  if (popped) await steerMessage(popped.item.content, popped.item.pinnedSkills);
}

export async function sendQueuedMessageNow(queueId: string): Promise<void> {
  if (useSessionsStore.getState().isStreaming) return;
  const popped = popQueuedItem(queueId);
  if (!popped) return;
  useSessionsStore.getState().setSessionQueuePaused(popped.session.id, false);
  await dispatchTurnForSession(popped.session, popped.item.content, popped.item.pinnedSkills);
}

export function editQueuedMessage(queueId: string): void {
  const popped = popQueuedItem(queueId);
  if (!popped) return;
  if (popped.item.pinnedSkills.length > 0) {
    for (const name of popped.item.pinnedSkills) useSkillsStore.getState().pinSkill(name);
  }
  const sess = useSessionsStore.getState();
  sess.setComposerDraft(popped.item.content);
  sess.setRewoundDraft({ text: popped.item.content, seq: Date.now() });
}

export function removeQueuedMessage(queueId: string): void { void popQueuedItem(queueId); }
