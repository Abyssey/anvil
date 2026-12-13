import { beforeEach, describe, expect, it } from "vitest";
import { useSessionsStore } from "@/features/sessions";
import { MAX_TRAIL_SESSIONS, useTrailStore } from "@/features/trail/store";

describe("bounded store eviction on session delete", () => {
  beforeEach(() => {
    useSessionsStore.getState().reset();
    useTrailStore.getState().reset();
  });

  it("evicts oldest collapsed trail state once session entries exceed MAX_TRAIL_SESSIONS", () => {
    const store = useTrailStore.getState();
    for (let i = 0; i < MAX_TRAIL_SESSIONS + 4; i += 1) {
      store.toggleSpanCollapsed(`s-${i}`, "sub-1");
    }

    const keys = Object.keys(useTrailStore.getState().collapsedBySession);
    expect(keys).toHaveLength(MAX_TRAIL_SESSIONS);
    expect(useTrailStore.getState().collapsedBySession["s-0"]).toBeUndefined();
    expect(useTrailStore.getState().collapsedBySession["s-3"]).toBeUndefined();
    expect(useTrailStore.getState().isSpanCollapsed(`s-${MAX_TRAIL_SESSIONS + 3}`, "sub-1")).toBe(true);
  });

  it("refreshes LRU order when toggling a span in an existing session", () => {
    const store = useTrailStore.getState();
    for (let i = 0; i < MAX_TRAIL_SESSIONS; i += 1) {
      store.toggleSpanCollapsed(`s-${i}`, "sub-1");
    }
    store.toggleSpanCollapsed("s-0", "sub-2");
    store.toggleSpanCollapsed("s-new", "sub-1");

    expect(useTrailStore.getState().collapsedBySession["s-0"]).toEqual({
      "sub-1": true,
      "sub-2": true,
    });
    expect(useTrailStore.getState().collapsedBySession["s-1"]).toBeUndefined();
  });

  it("drops per-session stream, error, notice, unread attention, and trail caches when evicted", () => {
    const sessionsStore = useSessionsStore.getState();
    sessionsStore.startSessionStreaming("s-victim", 1_000);
    sessionsStore.setSessionStreamError("s-victim", "boom");
    sessionsStore.setSessionNotice("s-victim", { kind: "workspace_busy", blocking_session_id: "s-keep" });
    sessionsStore.markSessionAttention("s-victim", "completed");
    sessionsStore.markSessionAttention("s-keep", "awaiting_approval");
    sessionsStore.startSessionStreaming("s-keep", 2_000);
    useTrailStore.getState().toggleSpanCollapsed("s-victim", "sub-1");
    useTrailStore.getState().toggleSpanCollapsed("s-keep", "sub-1");

    sessionsStore.evictSession("s-victim");
    useTrailStore.getState().evictSession("s-victim");

    const nextSessions = useSessionsStore.getState();
    expect(nextSessions.streamingBySession["s-victim"]).toBeUndefined();
    expect(nextSessions.errorsBySession["s-victim"]).toBeUndefined();
    expect(nextSessions.noticeBySession["s-victim"]).toBeUndefined();
    expect(nextSessions.unreadAttentionBySession["s-victim"]).toBeUndefined();
    expect(nextSessions.streamingBySession["s-keep"]).toBeDefined();
    expect(nextSessions.unreadAttentionBySession["s-keep"]).toBe("awaiting_approval");

    expect(useTrailStore.getState().collapsedBySession["s-victim"]).toBeUndefined();
    expect(useTrailStore.getState().collapsedBySession["s-keep"]).toEqual({ "sub-1": true });
  });
});
