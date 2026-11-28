import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "../../../astryx-themes";
import {
  WorkspaceProvider,
  type WorkspaceActions,
  type WorkspaceContextValue,
  type WorkspaceState,
} from "../../../state/workspaceContext";
import { TraceDrawer } from "../TraceDrawer";

function makeTraceContext(
  stateOverrides: Partial<WorkspaceState> = {},
  actionOverrides: Partial<WorkspaceActions> = {},
): WorkspaceContextValue {
  const session = {
    id: "sess-trace",
    project_id: "proj-1",
    title: "Refactor auth flow",
    workspace_path: "/work/repo",
    mode: "auto" as const,
    status: "idle" as const,
    pending_interrupt: null,
    created_at: "2026-11-28T05:00:00Z",
    updated_at: "2026-11-28T05:00:05Z",
  };
  const state: WorkspaceState = {
    settings: {
      baseUrl: "http://localhost:8001/v1",
      model: "qwen3.8-flash",
      apiKey: "sk-test",
      enableThinking: true,
    },
    settingsOpen: false,
    addProjectOpen: false,
    skillsOpen: false,
    memoryOpen: false,
    installedSkills: [],
    pinnedSkills: [],
    projects: [],
    activeProjectId: "proj-1",
    sessions: [session],
    activeSession: session,
    messages: [
      {
        id: "m-u1",
        session_id: "sess-trace",
        role: "user",
        content: "auth.py를 점검하고 수정해줘",
        thinking: "",
        tool_calls: [],
        created_at: "2026-11-28T05:00:00Z",
      },
      {
        id: "m-a1",
        session_id: "sess-trace",
        role: "assistant",
        content: "수정을 완료했습니다.",
        thinking: "Checking auth module.",
        tool_calls: [
          {
            id: "tc-1",
            name: "grep",
            args: { pattern: "配置文件" },
            output: "Tool `grep` rejected: pattern contains unexpected Chinese (CJK Han)",
            status: "error",
            duration_ms: 3,
          },
          {
            id: "tc-2",
            name: "edit_file",
            args: { file_path: "/backend/app/domains/agent/auth.py" },
            output: "Updated file",
            status: "success",
            duration_ms: 19,
          },
        ],
        changed_files: ["backend/app/domains/agent/auth.py"],
        verification_stamp: "passed",
        trace: {
          duration_ms: 480,
          input_tokens: 610,
          output_tokens: 95,
          steps: [
            {
              step_index: 1,
              duration_ms: 220,
              input_tokens: 300,
              output_tokens: 45,
              has_thinking: true,
              tool_names: ["grep"],
            },
            {
              step_index: 2,
              duration_ms: 260,
              input_tokens: 310,
              output_tokens: 50,
              has_thinking: true,
              tool_names: ["edit_file"],
            },
          ],
        },
        created_at: "2026-11-28T05:00:04Z",
      },
    ],
    turnDurationsMs: {},
    hasMoreMessages: false,
    isLoadingOlderMessages: false,
    streamingAssistant: null,
    isStreaming: false,
    mode: "auto",
    workspacePath: "/work/repo",
    workspaceInfo: {
      path: "/work/repo",
      name: "repo",
      is_git_repo: true,
      branch: "main",
    },
    workspaceError: null,
    artifacts: { artifacts: [], walkthrough_plan: null },
    diff: null,
    diffFocus: null,
    rightDrawerTab: "trace",
    activeArtifactTab: "walkthrough",
    streamError: null,
    treeRevision: 0,
    ...stateOverrides,
  };

  const actions: WorkspaceActions = {
    openSettings: vi.fn(),
    closeSettings: vi.fn(),
    openAddProject: vi.fn(),
    closeAddProject: vi.fn(),
    openSkills: vi.fn(),
    closeSkills: vi.fn(),
    openMemory: vi.fn(),
    closeMemory: vi.fn(),
    refreshInstalledSkills: vi.fn().mockResolvedValue(undefined),
    pinSkill: vi.fn(),
    unpinSkill: vi.fn(),
    clearPinnedSkills: vi.fn(),
    updateSettings: vi.fn(),
    clearSettings: vi.fn(),
    addProject: vi.fn().mockResolvedValue(undefined),
    selectProject: vi.fn().mockResolvedValue(undefined),
    removeProject: vi.fn().mockResolvedValue(undefined),
    createNewSession: vi.fn().mockResolvedValue(undefined),
    selectSession: vi.fn().mockResolvedValue(undefined),
    removeSession: vi.fn().mockResolvedValue(undefined),
    setWorkspacePath: vi.fn().mockResolvedValue(undefined),
    setMode: vi.fn().mockResolvedValue(undefined),
    sendMessage: vi.fn().mockResolvedValue(undefined),
    loadOlderMessages: vi.fn().mockResolvedValue(undefined),
    stopStream: vi.fn(),
    resumeInterrupt: vi.fn().mockResolvedValue(undefined),
    openRightDrawer: vi.fn(),
    setActiveArtifactTab: vi.fn(),
    jumpToDiffHunk: vi.fn().mockResolvedValue(undefined),
    refreshDiff: vi.fn().mockResolvedValue(undefined),
    revertFromMessage: vi.fn().mockResolvedValue(undefined),
    revertDiffFiles: vi.fn().mockResolvedValue(undefined),
    saveArtifactToWorkspace: vi.fn().mockResolvedValue("/work/repo/docs/ONBOARDING.md"),
    saveTraceReport: vi.fn().mockResolvedValue("/work/repo/docs/AGENT_TRACE_LL.md"),
    ...actionOverrides,
  };
  return { state, actions, meta: { configured: true } };
}

describe("TraceDrawer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders Map module clusters, Timeline steps & guardrails, and saves L&L Markdown report", async () => {
    const saveTraceReport = vi.fn().mockResolvedValue("/work/repo/docs/AGENT_TRACE_LL.md");
    const jumpToDiffHunk = vi.fn().mockResolvedValue(undefined);
    const ctx = makeTraceContext({}, { saveTraceReport, jumpToDiffHunk });

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <WorkspaceProvider initialValue={ctx}>
          <TraceDrawer />
        </WorkspaceProvider>
      </Theme>,
    );

    // Map tab shows module trail and KPI badges
    expect(screen.getByText("backend/app/domains/agent")).toBeInTheDocument();
    expect(screen.getByText("610 in / 95 out tok")).toBeInTheDocument();
    expect(screen.getByText("1 guardrail")).toBeInTheDocument();

    // Clicking edited file jumps to diff
    fireEvent.click(screen.getByText("auth.py"));
    expect(jumpToDiffHunk).toHaveBeenCalledWith("backend/app/domains/agent/auth.py");

    // Switch to Timeline tab
    fireEvent.click(screen.getByRole("tab", { name: /Timeline/i }));
    expect(screen.getByText("Step 1 → grep")).toBeInTheDocument();
    expect(screen.getByText("Step 2 → edit_file")).toBeInTheDocument();
    expect(screen.getByText("LanguageGuard intercepted grep")).toBeInTheDocument();

    // Switch to L&L Export tab and save report
    fireEvent.click(screen.getByRole("tab", { name: /L&L Export/i }));
    fireEvent.click(screen.getByRole("button", { name: "Save Report" }));

    await waitFor(() => {
      expect(saveTraceReport).toHaveBeenCalledWith(
        "docs/AGENT_TRACE_LL.md",
        expect.stringContaining("# 에이전트 실행 트레이스 & L&L 리포트"),
      );
      expect(
        screen.getByText("Saved L&L trace report to /work/repo/docs/AGENT_TRACE_LL.md"),
      ).toBeInTheDocument();
    });
  });
});
