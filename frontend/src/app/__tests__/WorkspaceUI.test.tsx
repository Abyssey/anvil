import { Theme } from "@astryxdesign/core/theme";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { SettingsDialog, useAgentStore } from "@/features/agent";
import { useArtifactsStore } from "@/features/artifacts";
import { AddProjectDialog, useProjectsStore } from "@/features/projects";
import { useSessionsStore } from "@/features/sessions";
import { useSkillsStore } from "@/features/skills";
import { useWorkspaceStore, workspaceApi } from "@/features/workspace";
import { WorkspaceShell } from "../shell/WorkspaceShell";
import { useWorkbenchUiStore, type RightDrawerTab } from "../stores/workbenchUiStore";

const mockedActions = vi.hoisted(() => ({
  addProject: vi.fn().mockResolvedValue(undefined),
  selectProject: vi.fn().mockResolvedValue(undefined),
  removeProject: vi.fn().mockResolvedValue(undefined),
  createNewSession: vi.fn().mockResolvedValue(undefined),
  selectSession: vi.fn().mockResolvedValue(undefined),
  removeSession: vi.fn().mockResolvedValue(undefined),
  setMode: vi.fn().mockResolvedValue(undefined),
  loadOlderMessages: vi.fn().mockResolvedValue(undefined),
  revertFromMessage: vi.fn().mockResolvedValue(undefined),
  sendMessage: vi.fn().mockResolvedValue(undefined),
  enqueueMessage: vi.fn().mockResolvedValue(undefined),
  steerMessage: vi.fn().mockResolvedValue(undefined),
  steerQueuedMessage: vi.fn().mockResolvedValue(undefined),
  sendQueuedMessageNow: vi.fn().mockResolvedValue(undefined),
  editQueuedMessage: vi.fn(),
  removeQueuedMessage: vi.fn(),
  stopStream: vi.fn(),
  resumeInterrupt: vi.fn().mockResolvedValue(undefined),
  jumpToDiffHunk: vi.fn().mockResolvedValue(undefined),
  revertDiffFiles: vi.fn().mockResolvedValue(undefined),
  saveArtifactToWorkspace: vi.fn().mockResolvedValue("/repo/docs/ONBOARDING.md"),
}));

vi.mock("@/app/orchestration/workbenchActions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/orchestration/workbenchActions")>();
  return {
    ...actual,
    ...mockedActions,
  };
});

import { resetAllStores } from "@/app/orchestration/workbenchActions";

const DEFAULT_PROJECT = {
  id: "proj-1",
  name: "repo",
  path: "/repo",
  is_git_repo: true,
  branch: "main",
  created_at: "2026-11-22T00:00:00Z",
  updated_at: "2026-11-22T00:00:00Z",
};

const DEFAULT_SESSION = {
  id: "sess-1",
  project_id: "proj-1",
  title: "Code Onboarding",
  workspace_path: "/repo",
  mode: "ask" as const,
  status: "idle" as const,
  pending_interrupt: null,
  created_at: "2026-11-22T00:00:00Z",
  updated_at: "2026-11-22T00:00:00Z",
};

function seedStores(overrides: {
  projects?: Partial<ReturnType<typeof useProjectsStore.getState>>;
  workspace?: Partial<ReturnType<typeof useWorkspaceStore.getState>>;
  sessions?: Partial<ReturnType<typeof useSessionsStore.getState>>;
  agent?: Partial<ReturnType<typeof useAgentStore.getState>>;
  artifacts?: Partial<ReturnType<typeof useArtifactsStore.getState>>;
  skills?: Partial<ReturnType<typeof useSkillsStore.getState>>;
  ui?: {
    settingsOpen?: boolean;
    addProjectOpen?: boolean;
    skillsOpen?: boolean;
    memoryOpen?: boolean;
    rightDrawerTab?: RightDrawerTab;
  };
} = {}) {
  useProjectsStore.setState({
    projects: [DEFAULT_PROJECT],
    activeProjectId: "proj-1",
    ...overrides.projects,
  });
  useWorkspaceStore.setState({
    workspacePath: "/repo",
    workspaceInfo: { path: "/repo", name: "repo", is_git_repo: true, branch: "main" },
    diff: { workspace_path: "/repo", branch: "main", git_head: "abc123", files: [] },
    diffFocus: null,
    ...overrides.workspace,
  });
  useSessionsStore.setState({
    sessions: [DEFAULT_SESSION],
    activeSession: DEFAULT_SESSION,
    messages: [],
    turnDurationsMs: {},
    hasMoreMessages: false,
    isLoadingOlderMessages: false,
    streamingAssistant: null,
    isStreaming: false,
    mode: "ask",
    streamError: null,
    ...overrides.sessions,
  });
  useAgentStore.setState({
    settings: {
      baseUrl: "http://localhost:8001/v1",
      model: "qwen3.8-flash",
      apiKey: "sk-test",
      enableThinking: true,
    },
    ...overrides.agent,
  });
  useArtifactsStore.setState({
    artifacts: { artifacts: [], walkthrough_plan: null },
    activeArtifactTab: "walkthrough",
    ...overrides.artifacts,
  });
  if (overrides.skills) useSkillsStore.setState(overrides.skills);
  useWorkbenchUiStore.setState({
    settingsOpen: false,
    addProjectOpen: false,
    skillsOpen: false,
    memoryOpen: false,
    workspaceView: "chat",
    rightDrawerTab: null,
    ...overrides.ui,
  });
}

function WorkbenchTestHost() {
  const settingsOpen = useWorkbenchUiStore((s) => s.settingsOpen);
  const closeSettings = useWorkbenchUiStore((s) => s.closeSettings);
  const addProjectOpen = useWorkbenchUiStore((s) => s.addProjectOpen);
  const closeAddProject = useWorkbenchUiStore((s) => s.closeAddProject);
  const workspacePath = useWorkspaceStore((s) => s.workspacePath);
  return (
    <Theme theme={themes[defaultThemeSlug]}>
      <WorkspaceShell />
      <SettingsDialog isOpen={settingsOpen} onClose={closeSettings} />
      <AddProjectDialog
        isOpen={addProjectOpen}
        workspacePath={workspacePath}
        onClose={closeAddProject}
        onSelectProject={mockedActions.selectProject}
        onAddProject={mockedActions.addProject}
      />
    </Theme>
  );
}

const renderWorkspace = () => render(<WorkbenchTestHost />);

describe("Workspace UI (Astryx + HITL)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetAllStores();
    for (const fn of Object.values(mockedActions)) fn.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAllStores();
  });

  it("supports switching modes (Ask / Plan / Auto) and opening Settings", () => {
    seedStores();
    renderWorkspace();

    fireEvent.click(screen.getByRole("radio", { name: "Plan" }));
    expect(mockedActions.setMode).toHaveBeenCalledWith("plan");

    fireEvent.click(screen.getByRole("button", { name: /LLM Settings/i }));
    expect(useWorkbenchUiStore.getState().settingsOpen).toBe(true);
  });

  it("renders Plan approval bar and calls resumeInterrupt(approve) on Proceed", () => {
    seedStores({
      ui: { rightDrawerTab: "artifacts" },
      sessions: {
        mode: "plan",
        activeSession: {
          ...DEFAULT_SESSION,
          title: "Plan Run",
          mode: "plan",
          status: "awaiting_approval",
          pending_interrupt: {
            kind: "plan_review",
            summary: "Review implementation_plan.md",
            artifact_kind: "implementation_plan",
          },
        },
      },
      artifacts: {
        activeArtifactTab: "implementation_plan",
        artifacts: {
          artifacts: [
            {
              kind: "implementation_plan",
              title: "Implementation Plan",
              content: "# Plan\nEdit main.py",
              updated_at: "2026-11-22T00:00:00Z",
            },
          ],
          walkthrough_plan: null,
        },
      },
    });
    renderWorkspace();

    fireEvent.click(screen.getByRole("button", { name: "Proceed" }));
    expect(mockedActions.resumeInterrupt).toHaveBeenCalledWith("approve");
  });

  it("renders inline ShellApprovalCard and Walkthrough Chunk jump to Diff", () => {
    seedStores({
      ui: { rightDrawerTab: "artifacts" },
      sessions: {
        activeSession: {
          ...DEFAULT_SESSION,
          title: "Shell Run",
          mode: "plan",
          status: "awaiting_approval",
          pending_interrupt: {
            kind: "shell_approval",
            summary: "Approve pytest",
            command: "pytest -q",
            workspace: "/repo",
            reason: "Plan mode requires approval",
          },
        },
      },
      artifacts: {
        activeArtifactTab: "walkthrough",
        artifacts: {
          artifacts: [
            {
              kind: "walkthrough",
              title: "Walkthrough",
              content: "## Summary\nUpdated main.py",
              updated_at: "2026-11-22T00:00:00Z",
            },
          ],
          walkthrough_plan: {
            git_head: "abc123",
            chunks: [
              {
                id: "chunk-1",
                title: "Updates in backend",
                explanation: "Modified app.py (1 hunk).",
                file_hunks: [{ path: "backend/app.py", hunks: ["+12"] }],
              },
            ],
            other_files: [],
          },
        },
      },
    });
    renderWorkspace();

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(mockedActions.resumeInterrupt).toHaveBeenCalledWith("approve");

    fireEvent.click(screen.getByRole("button", { name: "backend/app.py (+12)" }));
    expect(mockedActions.jumpToDiffHunk).toHaveBeenCalledWith("backend/app.py", "+12");
  });

  it("renders empty-state onboarding prompt and unconfigured LLM banner when messages are empty", () => {
    seedStores({
      agent: {
        settings: { baseUrl: "", model: "qwen3.8-flash", apiKey: "", enableThinking: true },
      },
      sessions: { messages: [], streamingAssistant: null },
    });
    renderWorkspace();

    expect(screen.getByRole("heading", { name: "Anvil Coding Agent" })).toBeInTheDocument();
    expect(screen.getByText("Configure your LLM endpoint")).toBeInTheDocument();

    const onboardingBtn = screen.getByRole("button", {
      name: "이 프로젝트 구조와 핵심 의존성을 파악해서 온보딩 문서로 정리해줘",
    });
    fireEvent.click(onboardingBtn);
    expect(mockedActions.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("submits composer input once and keeps Stop clickable during streaming", () => {
    seedStores();
    const { unmount } = renderWorkspace();

    const textbox = screen.getByRole("textbox", { name: "Message input" });
    textbox.textContent = "Explain architecture";
    fireEvent.input(textbox);
    fireEvent.keyDown(textbox, { key: "Enter", code: "Enter" });

    expect(mockedActions.sendMessage).toHaveBeenCalledTimes(1);
    expect(mockedActions.sendMessage).toHaveBeenCalledWith("Explain architecture");
    unmount();

    seedStores({ sessions: { isStreaming: true } });
    renderWorkspace();
    const streamingBox = screen.getByRole("textbox", { name: "Message input" });
    expect(streamingBox).not.toHaveAttribute("aria-disabled", "true");
    const stopBtn = screen.getByRole("button", { name: /stop/i });
    expect(stopBtn).not.toBeDisabled();
    fireEvent.click(stopBtn);
    expect(mockedActions.stopStream).toHaveBeenCalledTimes(1);

    streamingBox.textContent = "Follow-up task";
    fireEvent.input(streamingBox);
    fireEvent.keyDown(streamingBox, { key: "Enter", code: "Enter" });
    expect(mockedActions.enqueueMessage).toHaveBeenCalledWith("Follow-up task");
  });

  it("shows inline Plan review controls when drawer is closed and supports Cancel (deny)", () => {
    seedStores({
      ui: { rightDrawerTab: null },
      sessions: {
        mode: "plan",
        activeSession: {
          ...DEFAULT_SESSION,
          title: "Plan Run",
          mode: "plan",
          status: "awaiting_approval",
          pending_interrupt: {
            kind: "plan_review",
            summary: "Review implementation_plan.md",
            artifact_kind: "implementation_plan",
          },
        },
      },
    });
    renderWorkspace();

    expect(screen.getByText("Plan ready for review")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Plan" }));
    expect(useWorkbenchUiStore.getState().rightDrawerTab).toBe("artifacts");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mockedActions.resumeInterrupt).toHaveBeenCalledWith("deny");
  });

  it("omits left sidebar collapse button and renders Add Project button", () => {
    seedStores();
    renderWorkspace();

    expect(screen.queryByRole("button", { name: /collapse/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Add Project/i })).toBeInTheDocument();
    expect(screen.getByRole("separator", { name: /Resize projects sidebar/i })).toBeInTheDocument();
  });

  it("never renders a New messages button and shows Loading older messages indicator while paginating", () => {
    seedStores({
      sessions: {
        hasMoreMessages: true,
        isLoadingOlderMessages: true,
        messages: [
          {
            id: "m1",
            session_id: "sess-1",
            role: "user",
            content: "First visible turn",
            thinking: "",
            tool_calls: [],
            created_at: "2026-11-22T00:00:00Z",
          },
          {
            id: "m2",
            session_id: "sess-1",
            role: "assistant",
            content: "Latest reply",
            thinking: "",
            tool_calls: [],
            created_at: "2026-11-22T00:00:01Z",
          },
        ],
      },
    });
    renderWorkspace();

    expect(screen.queryByRole("button", { name: /new messages/i })).not.toBeInTheDocument();
    expect(screen.getByText("Loading older messages...")).toBeInTheDocument();
  });

  it("filters project files and switches to dedicated file preview with Back to Files", async () => {
    vi.spyOn(workspaceApi, "getWorkspaceTree").mockResolvedValue([
      { name: "README.md", path: "README.md", is_dir: false, size: 12, children: [] },
      { name: "main.py", path: "main.py", is_dir: false, size: 40, children: [] },
    ]);
    vi.spyOn(workspaceApi, "getWorkspaceFile").mockResolvedValue({
      path: "main.py",
      content: "print('hello')\n",
      is_binary: false,
      truncated: false,
      size: 15,
    });

    seedStores({ ui: { rightDrawerTab: "files" } });
    renderWorkspace();

    const filterInput = await screen.findByPlaceholderText(/Filter files/i);
    await screen.findByText("README.md");
    fireEvent.change(filterInput, { target: { value: "main" } });
    expect(screen.queryByText("README.md")).not.toBeInTheDocument();
    expect(screen.getByText("main.py")).toBeInTheDocument();

    fireEvent.click(screen.getByText("main.py"));
    const backBtn = await screen.findByRole("button", { name: /Back to Files/i });
    const codeBlock = document.querySelector(".astryx-code-block");
    expect(codeBlock).toHaveAttribute("data-language", "python");
    expect(codeBlock).toHaveTextContent("print('hello')");

    fireEvent.click(backBtn);
    expect(screen.getByPlaceholderText(/Filter files/i)).toBeInTheDocument();
  });

  it("renders 1x4 icon-only Skills, Memory, LLM Settings, and theme dock in SideNav footer while keeping pure view and Right inspector panels controls in header", () => {
    seedStores({
      skills: { pinnedSkills: ["react-patterns"] },
      agent: { settings: { baseUrl: "", model: "", apiKey: "", enableThinking: true } },
    });
    renderWorkspace();

    const sideNav = screen.getByRole("navigation", { name: "Side navigation" });
    const skillsBtn = within(sideNav).getByRole("button", { name: "Skills" });
    const memoryBtn = within(sideNav).getByRole("button", { name: "Memory" });
    const settingsBtn = within(sideNav).getByRole("button", { name: "LLM Settings" });
    const themeBtn = within(sideNav).getByRole("button", {
      name: /Switch to (light|dark) mode/i,
    });

    expect(within(sideNav).queryByText("Skills")).not.toBeInTheDocument();
    expect(within(sideNav).queryByText("Memory")).not.toBeInTheDocument();
    expect(within(sideNav).queryByText("LLM Settings")).not.toBeInTheDocument();

    expect(skillsBtn).toHaveAttribute("data-variant", "secondary");
    expect(memoryBtn).toHaveAttribute("data-variant", "secondary");
    expect(settingsBtn).toHaveAttribute("data-variant", "secondary");
    expect(themeBtn).toHaveAttribute("data-variant", "secondary");

    fireEvent.click(skillsBtn);
    expect(useWorkbenchUiStore.getState().skillsOpen).toBe(true);

    fireEvent.click(memoryBtn);
    expect(useWorkbenchUiStore.getState().memoryOpen).toBe(true);

    fireEvent.click(settingsBtn);
    expect(useWorkbenchUiStore.getState().settingsOpen).toBe(true);

    const panelsGroup = screen.getByRole("group", { name: "Right inspector panels" });
    fireEvent.click(within(panelsGroup).getByRole("button", { name: "Files" }));
    expect(useWorkbenchUiStore.getState().rightDrawerTab).toBe("files");
    fireEvent.click(within(panelsGroup).getByRole("button", { name: "Diff" }));
    expect(useWorkbenchUiStore.getState().rightDrawerTab).toBe("diff");
    fireEvent.click(within(panelsGroup).getByRole("button", { name: "Artifacts" }));
    expect(useWorkbenchUiStore.getState().rightDrawerTab).toBe("artifacts");

    expect(screen.queryByText("main")).not.toBeInTheDocument();

    expect(screen.getByText("/react-patterns")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Remove \/react-patterns/i }));
    expect(useSkillsStore.getState().pinnedSkills).toEqual([]);
  });

  it("highlights only the active SideNav footer icon tile when its modal is open", () => {
    seedStores({ ui: { skillsOpen: true, memoryOpen: false, settingsOpen: false } });
    renderWorkspace();

    const sideNav = screen.getByRole("navigation", { name: "Side navigation" });
    expect(within(sideNav).getByRole("button", { name: "Skills" })).toHaveAttribute("data-variant", "primary");
    expect(within(sideNav).getByRole("button", { name: "Memory" })).toHaveAttribute("data-variant", "secondary");
    expect(within(sideNav).getByRole("button", { name: "LLM Settings" })).toHaveAttribute("data-variant", "secondary");
  });

  it("opens AddProjectDialog at parent directory and shows Already added / Open Existing Project for registered paths", async () => {
    const browseSpy = vi.spyOn(workspaceApi, "browseDirectories").mockImplementation(async (path) => {
      if (path === "/work/repo-a") {
        return {
          current_path: "/work/repo-a",
          parent_path: "/work",
          is_git_repo: true,
          branch: "main",
          directories: [],
        };
      }
      return {
        current_path: "/work",
        parent_path: "/",
        is_git_repo: false,
        branch: "",
        directories: [
          { name: "repo-a", path: "/work/repo-a", is_git_repo: true },
          { name: "repo-b", path: "/work/repo-b", is_git_repo: true },
        ],
      };
    });

    seedStores({
      ui: { addProjectOpen: true },
      workspace: { workspacePath: "/work/repo-a" },
      projects: {
        projects: [
          {
            id: "proj-a",
            name: "repo-a",
            path: "/work/repo-a",
            is_git_repo: true,
            branch: "main",
            created_at: "2026-11-22T00:00:00Z",
            updated_at: "2026-11-22T00:00:00Z",
          },
        ],
        activeProjectId: "proj-a",
      },
    });
    renderWorkspace();

    await screen.findByText("repo-b");
    expect(browseSpy).toHaveBeenCalledWith("/work");
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Add Project" })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByText("repo-a"));
    await within(dialog).findByText("Already added");
    fireEvent.click(within(dialog).getByRole("button", { name: "Open Existing Project" }));

    expect(mockedActions.selectProject).toHaveBeenCalledWith("proj-a");
    browseSpy.mockRestore();
  });

  it("renders per-turn Worked for durations and ticks live Working · timer while streaming", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-22T00:05:10.000Z"));
      seedStores({
        sessions: {
          isStreaming: true,
          turnDurationsMs: { a1: 74_000 },
          messages: [
            {
              id: "u1",
              session_id: "sess-1",
              role: "user",
              content: "Check backend",
              thinking: "",
              tool_calls: [],
              created_at: "2026-11-22T00:00:00.000Z",
            },
            {
              id: "a1",
              session_id: "sess-1",
              role: "assistant",
              content: "Backend checked.",
              thinking: "",
              tool_calls: [],
              created_at: "2026-11-22T00:00:05.000Z",
            },
            {
              id: "u2",
              session_id: "sess-1",
              role: "user",
              content: "Check frontend",
              thinking: "",
              tool_calls: [],
              created_at: "2026-11-22T00:01:00.000Z",
            },
            {
              id: "a2",
              session_id: "sess-1",
              role: "assistant",
              content: "Frontend checked.",
              thinking: "",
              tool_calls: [],
              created_at: "2026-11-22T00:01:08.000Z",
            },
          ],
          streamingAssistant: {
            content: "",
            thinking: "",
            toolCalls: [
              {
                id: "tc-live-1",
                name: "read_file",
                args: { file_path: "/backend/app.py" },
                output: "",
                status: "running",
                subagent: null,
              },
            ],
            startedAtMs: Date.now() - 3_000,
            textSplitAfterIndices: [],
            hasTrailingAssistantText: false,
          },
        },
      });

      renderWorkspace();

      expect(screen.getByText("Worked for 1m 14s")).toBeInTheDocument();
      expect(screen.getByText("Worked for 8s")).toBeInTheDocument();
      expect(screen.getByText("Working · 3s")).toBeInTheDocument();
      expect(screen.getByText("app.py 읽는 중...")).toBeInTheDocument();
      expect(screen.queryByText("read_file")).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(screen.getByText("Working · 4s")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("auto-collapses completed ExplorationGroups and preserves manual toggle state across re-renders", () => {
    const messages = [
      {
        id: "u1",
        session_id: "sess-1",
        role: "user" as const,
        content: "Inspect repo and edit app.py",
        thinking: "",
        tool_calls: [],
        created_at: "2026-11-22T00:00:00.000Z",
      },
      {
        id: "a1",
        session_id: "sess-1",
        role: "assistant" as const,
        content: "Done inspecting and editing.",
        thinking: "",
        tool_calls: [
          {
            id: "tc-1",
            name: "ls",
            args: { path: "/backend" },
            output: "app.py\nmain.py",
            status: "success",
            subagent: null,
          },
          {
            id: "tc-2",
            name: "read_file",
            args: { file_path: "/backend/app.py" },
            output: "print('hi')",
            status: "success",
            subagent: null,
          },
          {
            id: "tc-3",
            name: "edit_file",
            args: { file_path: "/backend/app.py" },
            output: "Updated",
            status: "success",
            subagent: null,
          },
        ],
        created_at: "2026-11-22T00:00:06.000Z",
      },
    ];

    const startedAtMs = Date.now();
    seedStores({
      sessions: {
        messages,
        isStreaming: true,
        streamingAssistant: {
          content: "Follow-up token 1",
          thinking: "",
          toolCalls: [
            {
              id: "st-1",
              name: "grep",
              args: { pattern: "WorkspaceProvider", path: "/frontend" },
              output: "workspaceContext.tsx:175",
              status: "success",
              subagent: null,
            },
            {
              id: "st-2",
              name: "execute",
              args: { command: "npm test" },
              output: "",
              status: "running",
              subagent: null,
            },
          ],
          startedAtMs,
          textSplitAfterIndices: [],
          hasTrailingAssistantText: false,
        },
      },
    });
    renderWorkspace();

    expect(screen.queryByText("edit_file")).not.toBeInTheDocument();
    expect(screen.queryByText("execute")).not.toBeInTheDocument();
    expect(screen.getByText("npm test 실행 중...")).toBeInTheDocument();
    const persistedTrigger = screen.getByRole("button", {
      name: "폴더 1개 탐색 · 파일 1개 읽음 · 파일 1개 수정",
    });
    expect(persistedTrigger).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(persistedTrigger);
    expect(persistedTrigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("read_file")).toBeInTheDocument();

    act(() => {
      useSessionsStore.setState({
        streamingAssistant: {
          content: "Follow-up token 1",
          thinking: "",
          toolCalls: [
            {
              id: "st-1",
              name: "grep",
              args: { pattern: "WorkspaceProvider", path: "/frontend" },
              output: "workspaceContext.tsx:175",
              status: "success",
              subagent: null,
            },
            {
              id: "st-2",
              name: "execute",
              args: { command: "npm test" },
              output: "1 failed",
              status: "error",
              subagent: null,
            },
          ],
          startedAtMs,
          textSplitAfterIndices: [],
          hasTrailingAssistantText: true,
        },
      });
    });

    expect(screen.getByText("실패 1건")).toBeInTheDocument();
    const streamingTrigger = screen.getByRole("button", {
      name: /검색 1회 · 명령 1회 실행/,
    });
    expect(streamingTrigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(streamingTrigger);
    expect(streamingTrigger).toHaveAttribute("aria-expanded", "true");

    act(() => {
      useSessionsStore.setState({
        streamingAssistant: {
          content: "Follow-up token 1 and token 2",
          thinking: "",
          toolCalls: [
            {
              id: "st-1",
              name: "grep",
              args: { pattern: "WorkspaceProvider", path: "/frontend" },
              output: "workspaceContext.tsx:175",
              status: "success",
              subagent: null,
            },
            {
              id: "st-2",
              name: "execute",
              args: { command: "npm test" },
              output: "1 failed",
              status: "error",
              subagent: null,
            },
            {
              id: "st-3",
              name: "read_file",
              args: { file_path: "/frontend/src/App.tsx" },
              output: "export function App() {}",
              status: "success",
              subagent: null,
            },
          ],
          startedAtMs,
          textSplitAfterIndices: [],
          hasTrailingAssistantText: true,
        },
      });
    });

    expect(
      screen.getByRole("button", { name: "폴더 1개 탐색 · 파일 1개 읽음 · 파일 1개 수정" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("button", { name: /파일 1개 읽음 · 검색 1회 · 명령 1회 실행/ }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByText("read_file").length).toBeGreaterThanOrEqual(2);
  });

  it("renders Verified stamp and Revert action on assistant turns, confirms via AlertDialog, and restores rewound prompt to Composer", async () => {
    seedStores({
      sessions: {
        messages: [
          {
            id: "u-turn-1",
            session_id: "sess-1",
            role: "user",
            content: "Refactor parser and run pytest",
            thinking: "",
            tool_calls: [],
            created_at: "2026-11-23T01:00:00Z",
          },
          {
            id: "a-turn-1",
            session_id: "sess-1",
            role: "assistant",
            content: "Refactored parser and verified tests.",
            thinking: "",
            tool_calls: [],
            checkpoint_id: "cp-111",
            changed_files: ["backend/parser.py", "tests/test_parser.py"],
            verification_stamp: "passed",
            created_at: "2026-11-23T01:00:08Z",
          },
        ],
      },
    });
    renderWorkspace();

    expect(screen.getByText("Verified")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Revert (2)" }));

    const alertDialog = screen.getByRole("alertdialog");
    expect(alertDialog).toHaveTextContent("Revert to before this turn?");
    expect(alertDialog).toHaveTextContent("backend/parser.py, tests/test_parser.py");

    fireEvent.click(within(alertDialog).getByRole("button", { name: "Revert Turn" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockedActions.revertFromMessage).toHaveBeenCalledWith("a-turn-1");

    act(() => {
      useSessionsStore.setState({
        messages: [],
        rewoundDraft: { text: "Refactor parser and run pytest", seq: 1 },
      });
    });

    expect(screen.getByRole("textbox", { name: "Message input" })).toHaveTextContent(
      "Refactor parser and run pytest",
    );
  });

  it("keeps Composer enabled while streaming, renders queued prompts with Steer/Edit/Remove, and supports Paused Send", () => {
    seedStores({
      sessions: {
        isStreaming: true,
        queuedBySession: {
          "sess-1": [
            {
              id: "q-1",
              content: "Switch focus to auth.py",
              pinnedSkills: ["verify"],
              createdAt: "2026-11-24T00:00:00Z",
            },
          ],
        },
        queuePausedBySession: { "sess-1": false },
      },
    });
    renderWorkspace();

    const input = screen.getByRole("textbox", { name: "Message input" });
    expect(input).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Switch focus to auth.py")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Steer" }));
    expect(mockedActions.steerQueuedMessage).toHaveBeenCalledWith("q-1");

    fireEvent.click(screen.getByRole("button", { name: "Edit queued message 1" }));
    expect(mockedActions.editQueuedMessage).toHaveBeenCalledWith("q-1");

    fireEvent.click(screen.getByRole("button", { name: "Remove queued message 1" }));
    expect(mockedActions.removeQueuedMessage).toHaveBeenCalledWith("q-1");

    act(() => {
      useSessionsStore.setState({
        isStreaming: false,
        queuedBySession: {
          "sess-1": [
            {
              id: "q-1",
              content: "Switch focus to auth.py",
              pinnedSkills: [],
              createdAt: "2026-11-24T00:00:00Z",
            },
          ],
        },
        queuePausedBySession: { "sess-1": true },
      });
    });

    expect(screen.getByText("Paused")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send queued message 1" }));
    expect(mockedActions.sendQueuedMessageNow).toHaveBeenCalledWith("q-1");
  });

  it("confirms via AlertDialog before deleting a session or removing a project", async () => {
    seedStores({
      projects: {
        projects: [
          {
            id: "proj-1",
            name: "alpha",
            path: "/repo/alpha",
            is_git_repo: true,
            branch: "main",
            created_at: "2026-11-23T00:00:00Z",
            updated_at: "2026-11-23T00:00:00Z",
          },
          {
            id: "proj-2",
            name: "beta",
            path: "/repo/beta",
            is_git_repo: true,
            branch: "dev",
            created_at: "2026-11-23T00:00:00Z",
            updated_at: "2026-11-23T00:00:00Z",
          },
        ],
      },
      sessions: {
        sessions: [
          {
            id: "sess-1",
            project_id: "proj-1",
            title: "Fix login bug",
            workspace_path: "/repo/alpha",
            mode: "ask",
            status: "idle",
            pending_interrupt: null,
            created_at: "2026-11-23T00:00:00Z",
            updated_at: "2026-11-23T00:00:00Z",
          },
        ],
      },
    });
    renderWorkspace();

    fireEvent.click(screen.getByRole("button", { name: "Delete Fix login bug" }));
    expect(mockedActions.removeSession).not.toHaveBeenCalled();

    const sessDialog = screen.getByRole("alertdialog");
    expect(sessDialog).toHaveTextContent(/Fix login bug/);
    fireEvent.click(within(sessDialog).getByRole("button", { name: "Delete Session" }));
    await waitFor(() => {
      expect(mockedActions.removeSession).toHaveBeenCalledWith("sess-1");
    });

    fireEvent.click(screen.getByRole("button", { name: "Remove project alpha" }));
    expect(mockedActions.removeProject).not.toHaveBeenCalled();

    const projDialog = screen.getByRole("alertdialog");
    expect(projDialog).toHaveTextContent(/alpha/);
    fireEvent.click(within(projDialog).getByRole("button", { name: "Remove Project" }));
    await waitFor(() => {
      expect(mockedActions.removeProject).toHaveBeenCalledWith("proj-1");
    });
  });

  it("disables the Ask/Plan/Auto mode selector while a pending interrupt is awaiting resolution", () => {
    seedStores({
      sessions: {
        mode: "auto",
        activeSession: {
          id: "sess-int",
          project_id: "proj-1",
          title: "Auto run paused",
          workspace_path: "/repo",
          mode: "auto",
          status: "awaiting_approval",
          pending_interrupt: {
            kind: "user_question",
            summary: "Pick target",
            questions: [
              {
                question: "Which module?",
                options: [
                  { label: "auth", recommended: true },
                  { label: "billing", recommended: false },
                ],
              },
            ],
          },
          created_at: "2026-11-23T00:00:00Z",
          updated_at: "2026-11-23T00:00:00Z",
        },
      },
    });
    renderWorkspace();

    const askRadio = screen.getByRole("radio", { name: "Ask" });
    expect(askRadio).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(askRadio);
    expect(mockedActions.setMode).not.toHaveBeenCalled();
  });

  it("renders assistant chat Markdown prose with fluid 100% contentWidth instead of a fixed 680px cap", () => {
    seedStores({
      sessions: {
        messages: [
          {
            id: "m-wide-u",
            session_id: "sess-1",
            role: "user",
            content: "Explain the layout width behavior",
            thinking: "",
            tool_calls: [],
            created_at: "2026-11-23T00:00:00Z",
          },
          {
            id: "m-wide-a",
            session_id: "sess-1",
            role: "assistant",
            content: "Fluid chat prose expands cleanly across the full center pane width.",
            thinking: "Checking prose width variable.",
            tool_calls: [],
            created_at: "2026-11-23T00:00:02Z",
          },
        ],
      },
    });
    renderWorkspace();

    const para = screen.getByText("Fluid chat prose expands cleanly across the full center pane width.");
    const pEl = para.closest<HTMLElement>('[role="paragraph"]');
    expect(pEl).not.toBeNull();
    expect(pEl?.style.getPropertyValue("--x-maxWidth")).toBe("100%");
  });
});
