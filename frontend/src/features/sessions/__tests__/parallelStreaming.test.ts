import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAgentStore } from "@/features/agent";
import { artifactsApi } from "@/features/agent";
import { useProjectsStore } from "@/features/workspace";
import { sessionsApi, useSessionsStore, type Session } from "@/features/sessions";
import { useSkillsStore } from "@/features/skills";
import { workspaceApi } from "@/features/workspace";
import { resetAllStores, selectSession, sendMessage, stopStream } from "@/app/orchestration/workbenchActions";

const SESS_1: Session = {
  id: "sess-1",
  project_id: "proj-1",
  title: "First Task",
  workspace_path: "/repo",
  mode: "ask",
  status: "idle",
  pending_interrupt: null,
  created_at: "2026-12-03T00:00:00Z",
  updated_at: "2026-12-03T00:00:00Z",
};

const SESS_2: Session = {
  ...SESS_1,
  id: "sess-2",
  title: "Second Task",
};

interface StreamHandle {
  signal: AbortSignal;
  emit: (event: string, data: Record<string, unknown>) => void;
  finish: () => void;
}

describe("per-session background multi-streaming", () => {
  beforeEach(() => {
    resetAllStores();
    vi.restoreAllMocks();
    useProjectsStore.setState({
      projects: [
        {
          id: "proj-1",
          name: "repo",
          path: "/repo",
          is_git_repo: true,
          branch: "main",
          created_at: "2026-12-03T00:00:00Z",
          updated_at: "2026-12-03T00:00:00Z",
        },
      ],
      activeProjectId: "proj-1",
    });
    localStorage.setItem(
      "llm.settings.v1",
      JSON.stringify({
        baseUrl: "http://127.0.0.1:8001/v1",
        model: "mock-model",
        apiKey: "sk-test",
        enableThinking: false,
      }),
    );
    useAgentStore.getState().hydrateSettings();
    useSessionsStore.setState({
      sessions: [SESS_1, SESS_2],
      activeSession: SESS_1,
      mode: "ask",
    });
    vi.spyOn(artifactsApi, "listArtifacts").mockResolvedValue({
      artifacts: [],
      walkthrough_plan: null,
    });
    vi.spyOn(workspaceApi, "validateWorkspace").mockResolvedValue({
      path: "/repo",
      name: "repo",
      is_git_repo: true,
      branch: "main",
    });
    vi.spyOn(workspaceApi, "getWorkspaceDiff").mockResolvedValue({
      workspace_path: "/repo",
      branch: "main",
      git_head: "abc",
      files: [],
    });
    vi.spyOn(useSkillsStore.getState(), "refreshInstalledSkills").mockResolvedValue(undefined);
  });

  it("keeps Session 1 streaming when switching to Session 2 and restores live view on return", async () => {
    const handles: Record<string, StreamHandle> = {};
    const finishedContent: Record<string, string> = { "sess-1": "", "sess-2": "" };

    vi.spyOn(sessionsApi, "streamMessage").mockImplementation(
      (sid, _body, _settings, signal, onEvent) =>
        new Promise<void>((resolve, reject) => {
          handles[sid] = {
            signal,
            emit: (event, data) => {
              if (event === "token" && typeof data.text === "string") {
                finishedContent[sid] += data.text;
              }
              onEvent({ event, data });
            },
            finish: resolve,
          };
          signal.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );
    vi.spyOn(sessionsApi, "getSession").mockImplementation(async (sid) => ({
      session: { ...(sid === "sess-1" ? SESS_1 : SESS_2), status: handles[sid] ? "running" : "idle" },
      messages: [
        {
          id: `u-${sid}`,
          session_id: sid,
          role: "user",
          content: `Prompt ${sid}`,
          thinking: "",
          tool_calls: [],
          created_at: "2026-12-03T00:00:01Z",
        },
      ],
      has_more_messages: false,
    }));
    vi.spyOn(sessionsApi, "listSessions").mockImplementation(async () =>
      useSessionsStore.getState().sessions,
    );

    // 1. Start stream on Session 1
    const p1 = sendMessage("Prompt sess-1");
    await vi.waitFor(() => expect(handles["sess-1"]).toBeDefined());
    handles["sess-1"].emit("token", { text: "alpha-" });
    expect(useSessionsStore.getState().isStreaming).toBe(true);
    expect(useSessionsStore.getState().streamingAssistant?.content).toBe("alpha-");

    // 2. Switch to Session 2 -> Session 1 MUST NOT be aborted
    await selectSession("sess-2");
    expect(handles["sess-1"].signal.aborted).toBe(false);
    expect(useSessionsStore.getState().activeSession?.id).toBe("sess-2");
    expect(useSessionsStore.getState().isStreaming).toBe(false);

    // Background tokens on Session 1 continue accumulating while Session 2 runs
    handles["sess-1"].emit("token", { text: "beta" });
    const p2 = sendMessage("Prompt sess-2");
    await vi.waitFor(() => expect(handles["sess-2"]).toBeDefined());
    handles["sess-2"].emit("token", { text: "gamma" });
    expect(useSessionsStore.getState().isStreaming).toBe(true);
    expect(useSessionsStore.getState().streamingAssistant?.content).toBe("gamma");

    // 3. Switch back to Session 1 -> live streaming state is restored intact
    await selectSession("sess-1");
    expect(useSessionsStore.getState().activeSession?.id).toBe("sess-1");
    expect(useSessionsStore.getState().isStreaming).toBe(true);
    expect(useSessionsStore.getState().streamingAssistant?.content).toBe("alpha-beta");
    expect(handles["sess-2"].signal.aborted).toBe(false);

    // 4. Stop only active Session 1 -> Session 2 stays running and finishes cleanly
    stopStream();
    expect(handles["sess-1"].signal.aborted).toBe(true);
    expect(handles["sess-2"].signal.aborted).toBe(false);
    handles["sess-2"].emit("done", { session_id: "sess-2" });
    handles["sess-2"].finish();

    await Promise.all([p1, p2]);
    expect(useSessionsStore.getState().streamingBySession).toEqual({});
  });
});
