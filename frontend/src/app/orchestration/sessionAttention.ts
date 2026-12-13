import { notifySessionAttention } from "@/shared/notifications";
import { useSessionsStore } from "@/features/sessions";

let attentionSelectHandler: ((sessionId: string) => void) | null = null;

export function setAttentionSelectHandler(handler: (sessionId: string) => void): void {
  attentionSelectHandler = handler;
}

export function notifySessionRunOutcome(params: {
  sessionId: string;
  isCurrentlyActive: boolean;
  sawInterrupt: boolean;
  sawError: boolean;
  wasAborted: boolean;
}): void {
  const { sessionId, isCurrentlyActive, sawInterrupt, sawError, wasAborted } = params;
  const state = useSessionsStore.getState();
  const title = state.sessions.find((s) => s.id === sessionId)?.title ?? "Session";
  const onSelect = (sid: string) => attentionSelectHandler?.(sid);

  if (sawInterrupt) {
    if (!isCurrentlyActive) state.markSessionAttention(sessionId, "awaiting_approval");
    notifySessionAttention({
      title: `${title} · Approval needed`,
      body: "Agent is waiting for your approval or response.",
      sessionId,
      onSelect,
    });
    return;
  }
  if (sawError) {
    if (!isCurrentlyActive) state.markSessionAttention(sessionId, "error");
    notifySessionAttention({
      title: `${title} · Error`,
      body: "An error occurred during this session run.",
      sessionId,
      onSelect,
    });
    return;
  }
  if (!wasAborted) {
    if (!isCurrentlyActive) state.markSessionAttention(sessionId, "completed");
    notifySessionAttention({
      title: `${title} · Completed`,
      body: "Agent turn completed.",
      sessionId,
      onSelect,
    });
  }
}
