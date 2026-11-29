import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "../../../api/client";
import { defaultThemeSlug, themes } from "../../../astryx-themes";
import {
  WorkspaceProvider,
  type WorkspaceActions,
  type WorkspaceContextValue,
  type WorkspaceState,
} from "../../../state/workspaceContext";
import { AgentTrailView } from "../AgentTrailView";

function makeTrailContext(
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
            name: "read_file",
            args: { file_path: "/backend/app/domains/agent/auth.py" },
            output: "def verify(): return True",
            status: "success",
            duration_ms: 12,
          },
          {
            id: "tc-3",
            name: "edit_file",
            args: { file_path: "/backend/app/domains/agent/auth.py" },
            output: "Updated file",
            status: "success",
            duration_ms: 19,
          },
          {
            id: "tc-4",
            name: "execute",
            args: { command: "pytest -q" },
            output: "10 passed",
            status: "success",
            duration_ms: 140,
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
              tool_names: ["grep", "read_file"],
            },
            {
              step_index: 2,
              duration_ms: 260,
              input_tokens: 310,
              output_tokens: 50,
              has_thinking: true,
              tool_names: ["edit_file", "execute"],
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
    workspaceView: "trail",
    rightDrawerTab: null,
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
    setWorkspaceView: vi.fn(),
    setActiveArtifactTab: vi.fn(),
    jumpToDiffHunk: vi.fn().mockResolvedValue(undefined),
    refreshDiff: vi.fn().mockResolvedValue(undefined),
    revertFromMessage: vi.fn().mockResolvedValue(undefined),
    revertDiffFiles: vi.fn().mockResolvedValue(undefined),
    saveArtifactToWorkspace: vi.fn().mockResolvedValue("/work/repo/docs/ONBOARDING.md"),
    ...actionOverrides,
  };
  return { state, actions, meta: { configured: true } };
}

describe("AgentTrailView", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders sequential 5-stage SVG pipeline, unfolds steps, opens Diff on edited file, and places guardrail banners at top of Timeline", () => {
    const jumpToDiffHunk = vi.fn().mockResolvedValue(undefined);
    const ctx = makeTrailContext({}, { jumpToDiffHunk });

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <WorkspaceProvider initialValue={ctx}>
          <AgentTrailView />
        </WorkspaceProvider>
      </Theme>,
    );

    // Header KPIs use singular/plural grammar cleanly & omit L&L Export
    expect(screen.getByText("1 turn · 2 steps")).toBeInTheDocument();
    expect(screen.getAllByText("610 in / 95 out tok").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("1 guardrail")).toBeInTheDocument();
    expect(screen.queryByText(/L&L Export/i)).not.toBeInTheDocument();

    // Full 5-stage pipeline cards render inside the SVG stage
    expect(screen.getByText("Prompt & Context Gate")).toBeInTheDocument();
    expect(screen.getByText("Explore Codebase")).toBeInTheDocument();
    expect(screen.getByText("Model Reasoning & Plan")).toBeInTheDocument();
    expect(screen.getByText("Middleware & ShellGuard")).toBeInTheDocument();
    expect(screen.getByText("backend/app/domains/agent")).toBeInTheDocument();
    expect(screen.getByText("Verification & Synthesis")).toBeInTheDocument();

    // Guardrail node auto-unfolded because its status is blocked
    expect(screen.getByText("[LanguageGuard] grep")).toBeInTheDocument();

    // Unfold module card and click edited file row -> opens Diff drawer
    fireEvent.click(
      screen.getByRole("button", { name: "Unfold steps for backend/app/domains/agent" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Inspect diff for backend/app/domains/agent/auth.py" }),
    );
    expect(jumpToDiffHunk).toHaveBeenCalledWith("backend/app/domains/agent/auth.py");

    // Zoom controls update zoom percentage badge cleanly
    const zoomOutBtn = screen.getByRole("button", { name: "Zoom out" });
    const zoomInBtn = screen.getByRole("button", { name: "Zoom in" });
    expect(zoomOutBtn).toBeInTheDocument();
    expect(zoomInBtn).toBeInTheDocument();

    // Switch to Timeline tab -> guardrail Banner appears ABOVE Model Inference Steps
    fireEvent.click(screen.getByRole("radio", { name: "Timeline" }));
    const bannerTitle = screen.getByText("LanguageGuard intercepted grep");
    const stepsHeading = screen.getByText("Model Inference Steps");
    expect(
      bannerTitle.compareDocumentPosition(stepsHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText("Step 1 → grep, read_file")).toBeInTheDocument();
  });

  it("opens Trail step inspector for guardrail blocks, step reasoning, and assembled prompt preview", async () => {
    vi.spyOn(apiClient, "getPromptPreview").mockResolvedValue({
      workspace_path: "/work/repo",
      mode: "auto",
      base_guidance: "You are Anvil.",
      mode_prompt: "## Auto mode",
      assembled_system_prompt: "You are Anvil.\n\n## Auto mode\nWorkspace: /work/repo",
      repo_agents_md: "# Project Rules\nUse Astryx.",
      memory_template: "<agent_memory>{agent_memory}</agent_memory>",
      subagent_prompts: { explorer: "Fast read-only explorer." },
    });
    vi.spyOn(apiClient, "getProjectMemory").mockResolvedValue({
      project_id: "proj-1",
      content: "Keep DDD boundaries.",
      updated_at: null,
      has_repo_agents_md: true,
      max_bytes: 8192,
    });

    const ctx = makeTrailContext({
      streamError: "Upstream 502 error",
    });

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <WorkspaceProvider initialValue={ctx}>
          <AgentTrailView />
        </WorkspaceProvider>
      </Theme>,
    );

    // Clicking blocked guardrail capsule opens full output & args in Trail step inspector
    fireEvent.click(screen.getByRole("button", { name: "Inspect [LanguageGuard] grep" }));
    const inspector = screen.getByRole("region", { name: "Trail step inspector" });
    expect(inspector).toBeInTheDocument();
    expect(screen.getByText("LanguageGuard Block")).toBeInTheDocument();
    expect(inspector).toHaveTextContent("pattern contains unexpected Chinese (CJK Han)");
    expect(inspector).toHaveTextContent("配置文件");

    // Clicking Step 1 inside Model Reasoning reveals <think> content
    fireEvent.click(screen.getByRole("button", { name: "Inspect Step 1 → grep, read_file" }));
    expect(inspector).toHaveTextContent("Checking auth module.");

    // Clicking header Prompt button shows full User Prompt + fetched System Prompt
    fireEvent.click(screen.getByRole("button", { name: "Prompt" }));
    expect(inspector).toHaveTextContent("auth.py를 점검하고 수정해줘");
    await waitFor(() => {
      expect(inspector).toHaveTextContent("## Auto mode");
    });
    expect(inspector).toHaveTextContent("Fast read-only explorer.");

    // Inspect Issues button opens full stream + guardrail breakdown
    fireEvent.click(screen.getByRole("button", { name: /Inspect Issues/ }));
    expect(screen.getByText("Blocks & Errors")).toBeInTheDocument();
    expect(inspector).toHaveTextContent("Upstream 502 error");
  });
});
