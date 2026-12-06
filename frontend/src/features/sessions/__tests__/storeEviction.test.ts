import { afterEach, describe, expect, it } from "vitest";
import { useSessionsStore } from "@/features/sessions";
import { MAX_TRAIL_CAMERAS, useTrailStore } from "@/features/trail/store";

afterEach(() => {
  useSessionsStore.getState().reset();
  useTrailStore.getState().reset();
});

describe("client store session eviction and trail camera LRU", () => {
  it("evicts all per-session maps in useSessionsStore without touching other sessions", () => {
    const store = useSessionsStore.getState();
    store.startSessionStreaming("s1", 100);
    store.setSessionStreamError("s1", "boom");
    store.setSessionNotice("s1", {
      kind: "workspace_busy",
      blocking_session_id: "s2",
      workspace_path: "/repo",
    });
    store.updateSessionQueue("s1", () => [
      { id: "q1", content: "queued", pinnedSkills: [], createdAt: "2026-12-07T00:00:00Z" },
    ]);
    store.setSessionQueuePaused("s1", true);

    store.startSessionStreaming("s2", 200);
    store.setSessionStreamError("s2", "keep-me");

    store.evictSession("s1");

    const next = useSessionsStore.getState();
    expect(next.streamingBySession.s1).toBeUndefined();
    expect(next.errorsBySession.s1).toBeUndefined();
    expect(next.noticeBySession.s1).toBeUndefined();
    expect(next.queuedBySession.s1).toBeUndefined();
    expect(next.queuePausedBySession.s1).toBeUndefined();
    expect(next.streamingBySession.s2).toBeDefined();
    expect(next.errorsBySession.s2).toBe("keep-me");
  });

  it("caps useTrailStore.trailCameras to MAX_TRAIL_CAMERAS (LRU) and supports evictSession", () => {
    const store = useTrailStore.getState();
    for (let i = 0; i < MAX_TRAIL_CAMERAS + 5; i += 1) {
      store.saveTrailCamera(`s-${i}`, {
        zoom: 1,
        panX: i,
        panY: i * 2,
        userAdjusted: false,
        autoFollow: true,
      });
    }
    const keys = Object.keys(useTrailStore.getState().trailCameras);
    expect(keys).toHaveLength(MAX_TRAIL_CAMERAS);
    expect(keys).not.toContain("s-0");
    expect(keys).not.toContain("s-4");
    expect(keys).toContain(`s-${MAX_TRAIL_CAMERAS + 4}`);

    // Touch oldest surviving entry (s-5) so s-6 becomes LRU and gets evicted next.
    const touched = { zoom: 1.5, panX: 99, panY: 99, userAdjusted: true, autoFollow: false };
    store.saveTrailCamera("s-5", touched);
    store.saveTrailCamera("s-new", {
      zoom: 1,
      panX: 1,
      panY: 1,
      userAdjusted: false,
      autoFollow: true,
    });
    const afterTouch = useTrailStore.getState().trailCameras;
    expect(afterTouch["s-5"]).toEqual(touched);
    expect(afterTouch["s-6"]).toBeUndefined();

    store.evictSession("s-5");
    expect(useTrailStore.getState().getTrailCamera("s-5")).toBeNull();
  });
});
