import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Theme } from "@astryxdesign/core/theme";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { createStreamDeltaBatcher } from "@/app/orchestration/streamDeltaBatcher";
import { agentApi } from "@/features/agent";
import {
  type ChatMessage,
  type Session,
  useBtwStore,
  useSessionsStore,
} from "@/features/sessions";
import { PersistedMessageList } from "@/features/sessions/components/PersistedMessageList";
import { StreamingTurnTail } from "@/features/sessions/components/StreamingTurnTail";
import { TrailInspectorPanel } from "@/features/trail/components/TrailInspectorPanel";
import { deriveSessionTrace } from "@/features/trail/trace/sessionTrace";
import { buildWaterfallTurns } from "@/features/trail/trace/waterfall";

const SAMPLE_SESSION: Session = {
  id: "sess-perf",
  project_id: "proj-1",
  title: "Perf Session",
  workspace_path: "/repo",
  workspace_kind: "local",
  mode: "approve",
  status: "idle",
  pending_interrupt: null,
  created_at: "2026-12-11T00:00:00Z",
  updated_at: "2026-12-11T00:00:00Z",
};

const SAMPLE_MESSAGES: ChatMessage[] = [
  {
    id: "u-1",
    session_id: "sess-perf",
    role: "user",
    content: "Inspect app.py",
    thinking: "",
    tool_calls: [],
    created_at: "2026-12-11T00:00:01Z",
  },
  {
    id: "a-1",
    session_id: "sess-perf",
    role: "assistant",
    content: "Checked app.py and everything looks clean.",
    thinking: "",
    tool_calls: [
      {
        id: "tc-1",
        name: "read_file",
        args: { file_path: "/app.py" },
        output: "print('ok')",
        status: "success",
      },
    ],
    created_at: "2026-12-11T00:00:05Z",
  },
];

describe("frontend streaming performance & leak regressions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useSessionsStore.getState().reset();
    useBtwStore.getState().reset();
  });

  it("coalesces bursts of SSE tokens via leading-edge + rAF batching and flushes on demand", () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

    const commits: Array<{ sid: string; tok: string; thk: string }> = [];
    const batcher = createStreamDeltaBatcher((sid, tok, thk) => {
      commits.push({ sid, tok, thk });
    });

    for (let i = 0; i < 40; i += 1) {
      batcher.enqueue("s1", "token", `t${i} `);
    }
    // Leading token flushed immediately (0ms TTFT); remaining 39 coalesced into pending bucket
    expect(commits).toHaveLength(1);
    expect(commits[0].tok).toBe("t0 ");

    // Flush frame
    rafCallbacks.shift()?.(16);
    expect(commits).toHaveLength(2);
    expect(commits[1].tok).toContain("t1 ");
    expect(commits[1].tok).toContain("t39 ");

    // Structural flush drains synchronously before frame fires
    batcher.enqueue("s1", "thinking", "plan-");
    batcher.enqueue("s1", "token", "final");
    batcher.flush("s1");
    expect(commits).toHaveLength(3);
    expect(commits[2]).toEqual({ sid: "s1", tok: "final", thk: "plan-" });
    batcher.clearAll();
  });

  it("keeps PersistedMessageList at 1 commit while streaming 30 token deltas", async () => {
    useSessionsStore.setState({
      sessions: [SAMPLE_SESSION],
      activeSession: SAMPLE_SESSION,
      messages: SAMPLE_MESSAGES,
    });
    useSessionsStore.getState().startSessionStreaming("sess-perf", Date.now());

    let persistedRenders = 0;
    const onToggleGroup = () => undefined;
    const onRequestRevert = () => undefined;
    const onGrowth = () => undefined;
    const openOverrides: Record<string, boolean> = {};

    function Host() {
      const messages = useSessionsStore((s) => s.messages);
      const turnDurationsMs = useSessionsStore((s) => s.turnDurationsMs);
      const isStreaming = useSessionsStore((s) => s.isStreaming);
      persistedRenders += 1;
      return (
        <Theme theme={themes[defaultThemeSlug]}>
          <PersistedMessageList
            messages={messages}
            turnDurationsMs={turnDurationsMs}
            isStreaming={isStreaming}
            isRevertingTurn={false}
            openOverrides={openOverrides}
            onToggleGroup={onToggleGroup}
            onRequestRevert={onRequestRevert}
          />
          <StreamingTurnTail
            sessionKey="sess-perf"
            openOverrides={openOverrides}
            onToggleGroup={onToggleGroup}
            onContentGrowth={onGrowth}
          />
        </Theme>
      );
    }

    const { findByText } = render(<Host />);
    expect(persistedRenders).toBe(1);

    act(() => {
      for (let i = 0; i < 30; i += 1) {
        useSessionsStore.getState().appendSessionDeltas("sess-perf", `word${i} `, "");
      }
    });

    // Host + PersistedMessageList never re-rendered during all 30 token deltas!
    expect(persistedRenders).toBe(1);
    expect(useSessionsStore.getState().streamingAssistant?.content).toContain("word29");
    expect(await findByText(/word29/)).toBeInTheDocument();
  });

  it("fetches TrailInspectorPanel prompt memory once and aborts on unmount", async () => {
    let capturedSignal: AbortSignal | undefined;
    const promptSpy = vi.spyOn(agentApi, "getPromptPreview").mockImplementation((_p, _m, sig) => {
      capturedSignal = sig;
      return new Promise(() => undefined); // keep pending to test abort on unmount
    });
    const memorySpy = vi.fn().mockResolvedValue({ content: "remember me" });

    const { unmount } = render(
      <Theme theme={themes[defaultThemeSlug]}>
        <TrailInspectorPanel
          selection={{ mode: "prompt" }}
          turns={[]}
          issues={[]}
          workspacePath="/repo"
          activeProjectId="proj-1"
          mode="approve"
          pinnedSkills={[]}
          installedSkills={[]}
          fetchProjectMemory={memorySpy}
          onClose={() => undefined}
          onSelectPayload={() => undefined}
          onJumpToDiff={() => undefined}
        />
      </Theme>,
    );

    expect(promptSpy).toHaveBeenCalledTimes(1);
    expect(memorySpy).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(false);

    unmount();
    expect(capturedSignal?.aborted).toBe(true);
  });

  it("caps useBtwStore at 16 entries and prunes dead keys in useSessionsStore", () => {
    for (let i = 0; i < 20; i += 1) {
      useBtwStore.getState().startBtw(`s-${i}`, `Question ${i}`);
      useBtwStore.getState().finishBtw(`s-${i}`);
    }
    expect(Object.keys(useBtwStore.getState().btwBySession).length).toBeLessThanOrEqual(16);

    const store = useSessionsStore.getState();
    store.setSessionStreamError("dead-sess", "boom");
    store.setSessionQueuePaused("dead-sess", true);
    store.setSessionStreamError("sess-perf", "err");
    store.setSessionStreamError("sess-perf", null);
    expect("sess-perf" in useSessionsStore.getState().errorsBySession).toBe(false);

    store.setSessions([SAMPLE_SESSION]);
    expect("dead-sess" in useSessionsStore.getState().errorsBySession).toBe(false);
    expect("dead-sess" in useSessionsStore.getState().queuePausedBySession).toBe(false);

    store.recordTurnDuration("a-1", 1200);
    store.recordTurnDuration("reverted-msg", 999);
    store.setMessages(SAMPLE_MESSAGES);
    expect(useSessionsStore.getState().turnDurationsMs).toEqual({ "a-1": 1200 });
  });

  it("computes WaterfallSpanNode.inspect lazily instead of eagerly during buildWaterfallTurns", () => {
    const stringifySpy = vi.spyOn(JSON, "stringify");
    const summary = deriveSessionTrace(SAMPLE_MESSAGES, null, "/repo");
    const turns = buildWaterfallTurns(summary, "all", "all", "/repo");

    expect(turns).toHaveLength(1);
    expect(turns[0].spans.length).toBeGreaterThan(0);
    // No eager JSON.stringify of tool args until user clicks span.inspect!
    expect(stringifySpy).not.toHaveBeenCalled();

    const payload = turns[0].spans[0].inspect;
    expect(payload.kind).toBe("tool");
    expect(stringifySpy).toHaveBeenCalled();
  });
});
