import { Theme } from "@astryxdesign/core/theme";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { useAgentStore, useArtifactsStore } from "@/features/agent";
import { useProjectsStore, useWorkspaceStore, workspaceApi } from "@/features/workspace";
import { AddProjectDialog } from "@/features/workspace/components/AddProjectDialog";
import { useSessionsStore } from "@/features/sessions";
import { useSkillsStore } from "@/features/skills";
import { WorkbenchSettingsDialog } from "../shell/WorkbenchSettingsDialog";
import { WorkspaceShell } from "../shell/WorkspaceShell";
import { useWorkbenchUiStore, type RightDrawerTab, type SettingsTab } from "../workbenchUiStore";

const mockedActions = vi.hoisted(() => ({
  addProject: vi.fn().mockResolvedValue(undefined),
  selectProject: vi.fn().mockResolvedValue(undefined),
  renameProject: vi.fn().mockResolvedValue(undefined),
  toggleProjectPin: vi.fn().mockResolvedValue(undefined),
  removeProject: vi.fn().mockResolvedValue(undefined),
  createNewSession: vi.fn().mockResolvedValue(undefined),
  selectSession: vi.fn().mockResolvedValue(undefined),
  renameSession: vi.fn().mockResolvedValue(undefined),
  toggleSessionPin: vi.fn().mockResolvedValue(undefined),
  removeSession: vi.fn().mockResolvedValue(undefined),
  setMode: vi.fn().mockResolvedValue(undefined),
  loadOlderMessages: vi.fn().mockResolvedValue(undefined),
  revertFromMessage: vi.fn().mockResolvedValue(undefined),
  compactSession: vi.fn().mockResolvedValue(undefined),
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
  mode: "approve" as const,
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
    settingsTab?: SettingsTab | null;
    addProjectOpen?: boolean;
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
    mode: "approve",
    streamError: null,
    ...overrides.sessions,
  });
  useAgentStore.setState({
    settings: {
      baseUrl: "http://localhost:8001/v1",
      model: "local-coder",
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
    settingsTab: null,
    addProjectOpen: false,
    workspaceView: "chat",
    rightDrawerTab: null,
    ...overrides.ui,
  });
}

function WorkbenchTestHost() {
  const settingsTab = useWorkbenchUiStore((s) => s.settingsTab);
  const setSettingsTab = useWorkbenchUiStore((s) => s.setSettingsTab);
  const closeSettings = useWorkbenchUiStore((s) => s.closeSettings);
  const addProjectOpen = useWorkbenchUiStore((s) => s.addProjectOpen);
  const closeAddProject = useWorkbenchUiStore((s) => s.closeAddProject);
  const workspacePath = useWorkspaceStore((s) => s.workspacePath);
  const workspaceInfo = useWorkspaceStore((s) => s.workspaceInfo);
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  return (
    <Theme theme={themes[defaultThemeSlug]}>
      <WorkspaceShell />
      <WorkbenchSettingsDialog
        activeTab={settingsTab}
        workspacePath={workspacePath}
        workspaceName={workspaceInfo?.name}
        projectId={activeProjectId}
        onSelectTab={setSettingsTab}
        onClose={closeSettings}
        onLlmSaved={() => undefined}
      />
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

  it("supports switching permission modes (Ask before edits / Full auto with confirmation), + menu actions, and opening Settings", async () => {
    seedStores();
    renderWorkspace();

    fireEvent.click(screen.getByRole("button", { name: "Ask before edits" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Full auto/ }));
    const confirmDialog = await screen.findByRole("alertdialog");
    expect(confirmDialog).toHaveTextContent("Enable Full auto mode?");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mockedActions.setMode).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Ask before edits" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Full auto/ }));
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Enable Full auto" }));
    await waitFor(() => expect(mockedActions.setMode).toHaveBeenCalledWith("auto"));

    fireEvent.click(screen.getByRole("button", { name: "Add context or files" }));
    expect(await screen.findByRole("menuitem", { name: "Upload photos & files" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Reference workspace files (@)" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Commands & skills (/)" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Settings$/i }));
    expect(useWorkbenchUiStore.getState().settingsTab).toBe("llm");
  });

  it("renders Plan approval bar and calls resumeInterrupt(approve) on Proceed", async () => {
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

    fireEvent.click(await screen.findByRole("button", { name: "Proceed" }, { timeout: 4000 }));
    expect(mockedActions.resumeInterrupt).toHaveBeenCalledWith("approve");
  });

  it("renders inline ShellApprovalCard and Walkthrough Chunk jump to Diff", async () => {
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
    fireEvent.click(screen.getByRole("button", { name: "Allow for session" }));
    expect(mockedActions.resumeInterrupt).toHaveBeenCalledWith("approve_session");
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(mockedActions.resumeInterrupt).toHaveBeenCalledWith("deny");

    fireEvent.click(await screen.findByRole("button", { name: "backend/app.py (+12)" }));
    expect(mockedActions.jumpToDiffHunk).toHaveBeenCalledWith("backend/app.py", "+12");
  });

  it("renders empty-state onboarding prompt and unconfigured LLM banner when messages are empty", () => {
    seedStores({
      agent: {
        settings: { baseUrl: "", model: "", apiKey: "", enableThinking: true },
      },
      sessions: { messages: [], streamingAssistant: null },
    });
    renderWorkspace();

    expect(screen.getByRole("heading", { name: "Anvil Coding Agent" })).toBeInTheDocument();
    expect(screen.getByText("Configure your LLM endpoint")).toBeInTheDocument();

    const onboardingBtn = screen.getByRole("button", {
      name: "Analyze project structure & dependencies",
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

  it("shows inline Plan review controls when drawer is closed and supports Cancel (deny)", async () => {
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

    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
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

  it("renders AGY sidebar header/footer, distilled header without Chat/Trail switcher, and unified 4-tab Settings modal", async () => {
    seedStores({
      skills: {
        installedSkills: [
          {
            name: "react-patterns",
            description: "React patterns",
            scope: "global",
            source_label: "global",
            path: "/skills/react-patterns/SKILL.md",
            deletable: true,
            enabled: true,
          },
          {
            name: "hidden-skill",
            description: "Hidden when disabled",
            scope: "global",
            source_label: "global",
            path: "/skills/hidden-skill/SKILL.md",
            deletable: true,
            enabled: false,
          },
        ],
      },
      agent: { settings: { baseUrl: "", model: "", apiKey: "", enableThinking: true } },
    });
    renderWorkspace();

    const sideNav = screen.getByRole("navigation", { name: "Side navigation" });
    expect(within(sideNav).getByRole("button", { name: "Search workspace" })).toBeInTheDocument();
    expect(within(sideNav).getByRole("button", { name: "New Session" })).toBeInTheDocument();
    expect(within(sideNav).getByRole("button", { name: "Add Project" })).toBeInTheDocument();

    const projectRow = within(sideNav).getByRole("button", { name: "repo" });
    expect(within(projectRow).queryByText("1")).not.toBeInTheDocument();
    expect(within(sideNav).queryByRole("button", { name: /Collapse/i })).not.toBeInTheDocument();
    expect(within(sideNav).getByRole("button", { name: /Code Onboarding/ })).toBeInTheDocument();
    fireEvent.click(projectRow);
    expect(within(sideNav).queryByRole("button", { name: /Code Onboarding/ })).not.toBeInTheDocument();
    fireEvent.click(projectRow);
    expect(within(sideNav).getByRole("button", { name: /Code Onboarding/ })).toBeInTheDocument();

    expect(
      within(sideNav).getByRole("button", { name: /Switch to (light|dark) mode/i }),
    ).toBeInTheDocument();
    const settingsBtn = within(sideNav).getByRole("button", { name: "Settings" });
    expect(settingsBtn).toBeInTheDocument();
    expect(within(sideNav).queryByRole("button", { name: "Memory" })).not.toBeInTheDocument();
    expect(within(sideNav).queryByRole("button", { name: "MCP Servers" })).not.toBeInTheDocument();

    // Header keeps ONLY right inspector panels (no Chat/Trail, Search, Export, or theme toggle)
    const header = screen.getByRole("toolbar", { name: "Workspace header" });
    expect(within(header).queryByRole("radio", { name: "Chat" })).not.toBeInTheDocument();
    expect(within(header).queryByRole("radio", { name: "Trail" })).not.toBeInTheDocument();
    expect(within(header).queryByRole("button", { name: /Search/i })).not.toBeInTheDocument();
    expect(within(header).queryByRole("button", { name: /Export/i })).not.toBeInTheDocument();
    expect(
      within(header).queryByRole("button", { name: /Switch to (light|dark) mode/i }),
    ).not.toBeInTheDocument();

    const panelsGroup = screen.getByRole("group", { name: "Right inspector panels" });
    fireEvent.click(within(panelsGroup).getByRole("button", { name: "Files" }));
    expect(useWorkbenchUiStore.getState().rightDrawerTab).toBe("files");
    fireEvent.click(within(panelsGroup).getByRole("button", { name: "Diff" }));
    expect(useWorkbenchUiStore.getState().rightDrawerTab).toBe("diff");
    fireEvent.click(within(panelsGroup).getByRole("button", { name: "Artifacts" }));
    expect(useWorkbenchUiStore.getState().rightDrawerTab).toBe("artifacts");

    // Clicking Settings opens the unified 4-tab modal (LLM, Skills, MCP, Memory) without a separate UI Quality tab
    fireEvent.click(settingsBtn);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("tab", { name: "LLM" })).toBeInTheDocument();
    expect(within(dialog).getByRole("tab", { name: "Skills (1)" })).toBeInTheDocument();
    expect(within(dialog).getByRole("tab", { name: "MCP" })).toBeInTheDocument();
    expect(within(dialog).getByRole("tab", { name: "Memory" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("tab", { name: /UI Quality/i })).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("tab", { name: "Skills (1)" }));
    expect(useWorkbenchUiStore.getState().settingsTab).toBe("skills");

    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(useWorkbenchUiStore.getState().settingsTab).toBeNull();

    // Only enabled skills appear in the composer "/" slash command menu
    const input = screen.getByRole("textbox", { name: "Message input" });
    input.textContent = "/";
    fireEvent.input(input);
    expect(screen.getByText("/react-patterns")).toBeInTheDocument();
    expect(screen.queryByText("/hidden-skill")).not.toBeInTheDocument();
  });

  it("highlights the Settings footer row whenever any settings tab is active", () => {
    seedStores({ ui: { settingsTab: "skills" } });
    renderWorkspace();

    const sideNav = screen.getByRole("navigation", { name: "Side navigation" });
    expect(within(sideNav).getByRole("button", { name: "Settings" })).toHaveAttribute("aria-current", "page");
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
      expect(screen.getByText("Reading app.py...")).toBeInTheDocument();
      expect(screen.queryByText("read_file")).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(screen.getByText("Working · 4s")).toBeInTheDocument();

      // Clicking Worked for opens Execution Trail and surfaces the back-to-Chat button
      fireEvent.click(screen.getByRole("button", { name: "Worked for 1m 14s" }));
      expect(useWorkbenchUiStore.getState().workspaceView).toBe("trail");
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
    expect(screen.getByText("Running npm test...")).toBeInTheDocument();
    const persistedTrigger = screen.getByRole("button", {
      name: "Listed 1 dir · Read 1 file · Edited 1 file",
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

    expect(screen.getByText("1 failed")).toBeInTheDocument();
    const streamingTrigger = screen.getByRole("button", {
      name: /1 search · Ran 1 cmd/,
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
      screen.getByRole("button", { name: "Listed 1 dir · Read 1 file · Edited 1 file" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("button", { name: /Read 1 file · 1 search · Ran 1 cmd/ }),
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
    fireEvent.click(screen.getByRole("button", { name: "Turn actions" }));
    expect(await screen.findByRole("menuitem", { name: /Fork/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Revert (2)" }));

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

  it("opens sibling ContextMenus on projects/sessions for Rename, Pin, and guarded Delete confirmation", async () => {
    seedStores({
      projects: {
        projects: [
          {
            id: "proj-1",
            name: "alpha",
            path: "/repo/alpha",
            is_pinned: false,
            is_git_repo: true,
            branch: "main",
            created_at: "2026-11-23T00:00:00Z",
            updated_at: "2026-11-23T00:00:00Z",
          },
          {
            id: "proj-2",
            name: "beta",
            path: "/repo/beta",
            is_pinned: false,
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
            is_pinned: false,
            pending_interrupt: null,
            created_at: "2026-11-23T00:00:00Z",
            updated_at: "2026-11-23T00:00:00Z",
          },
        ],
      },
    });
    renderWorkspace();

    const sideNav = screen.getByRole("navigation", { name: "Side navigation" });
    const sessionRow = within(sideNav).getByRole("button", { name: /Fix login bug/ });
    fireEvent.contextMenu(sessionRow);

    const sessionMenu = await screen.findByRole("menu", { name: "Fix login bug session actions" });
    expect(screen.queryByRole("menu", { name: "alpha project actions" })).not.toBeInTheDocument();
    fireEvent.click(within(sessionMenu).getByRole("menuitem", { name: "Pin to top" }));
    expect(mockedActions.toggleSessionPin).toHaveBeenCalledWith("sess-1", true);

    fireEvent.contextMenu(sessionRow);
    const renameItem = await screen.findByRole("menuitem", { name: "Rename" });
    fireEvent.click(renameItem);
    const renameDialog = await screen.findByRole("dialog");
    expect(renameDialog).toHaveTextContent("Rename Session");
    fireEvent.change(within(renameDialog).getByRole("textbox", { name: /Session Title/i }), {
      target: { value: "Fixed Login Flow" },
    });
    fireEvent.click(within(renameDialog).getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(mockedActions.renameSession).toHaveBeenCalledWith("sess-1", "Fixed Login Flow");
    });

    fireEvent.contextMenu(sessionRow);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(mockedActions.removeSession).not.toHaveBeenCalled();

    const sessDialog = screen.getByRole("alertdialog");
    expect(sessDialog).toHaveTextContent(/Fix login bug/);
    fireEvent.click(within(sessDialog).getByRole("button", { name: "Delete Session" }));
    await waitFor(() => {
      expect(mockedActions.removeSession).toHaveBeenCalledWith("sess-1");
    });

    const projectRow = within(sideNav).getByRole("button", { name: /^alpha(\s|$)/ });
    fireEvent.contextMenu(projectRow);
    const projectMenu = await screen.findByRole("menu", { name: "alpha project actions" });
    fireEvent.click(within(projectMenu).getByRole("menuitem", { name: "Rename" }));
    const projRenameDialog = await screen.findByRole("dialog");
    expect(projRenameDialog).toHaveTextContent("Rename Project");
    fireEvent.change(within(projRenameDialog).getByRole("textbox", { name: /Project Name/i }), {
      target: { value: "Alpha App" },
    });
    fireEvent.click(within(projRenameDialog).getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(mockedActions.renameProject).toHaveBeenCalledWith("proj-1", "Alpha App");
    });

    fireEvent.contextMenu(projectRow);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(mockedActions.removeProject).not.toHaveBeenCalled();

    const projDialog = await screen.findByRole("dialog");
    expect(projDialog).toHaveTextContent(/alpha/);
    fireEvent.click(within(projDialog).getByRole("button", { name: "Remove Project" }));
    await waitFor(() => {
      expect(mockedActions.removeProject).toHaveBeenCalledWith("proj-1", false);
    });
  });

  it("supports opt-in disk/NAS folder deletion in DeleteProjectDialog and surfaces errors", async () => {
    seedStores({
      projects: {
        projects: [
          DEFAULT_PROJECT,
          { ...DEFAULT_PROJECT, id: "proj-2", name: "alpha", path: "/volume1/nas/alpha" },
        ],
        activeProjectId: "proj-2",
      },
    });
    mockedActions.removeProject.mockRejectedValueOnce(
      new Error("Refusing to delete protected directory"),
    );
    renderWorkspace();

    const sideNav = screen.getByRole("navigation", { name: "Side navigation" });
    fireEvent.contextMenu(within(sideNav).getByRole("button", { name: /^alpha(\s|$)/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    const checkbox = within(dialog).getByRole("checkbox", {
      name: /Also permanently delete the project folder from disk/,
    });
    expect(checkbox).not.toBeChecked();
    fireEvent.click(checkbox);

    expect(dialog).toHaveTextContent("Permanent deletion");
    expect(dialog).toHaveTextContent("/volume1/nas/alpha");

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete Project & Folder" }));
    await waitFor(() => {
      expect(mockedActions.removeProject).toHaveBeenCalledWith("proj-2", true);
    });
    expect(screen.getByRole("dialog")).toHaveTextContent("Refusing to delete protected directory");

    mockedActions.removeProject.mockResolvedValueOnce(undefined);
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete Project & Folder" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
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

    const permTrigger = screen.getByRole("button", { name: /Full auto/ });
    expect(screen.getByLabelText("Full auto active")).toBeInTheDocument();
    expect(
      permTrigger.hasAttribute("disabled") || permTrigger.getAttribute("aria-disabled") === "true",
    ).toBe(true);
    fireEvent.click(permTrigger);
    expect(mockedActions.setMode).not.toHaveBeenCalled();
  });

  it("renders assistant chat Markdown prose with a zoom-scalable 46rem readable measure (~68-72ch)", () => {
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
            content: "Readable chat prose uses a zoom-scalable 46rem measure.",
            thinking: "Checking prose width variable.",
            tool_calls: [],
            created_at: "2026-11-23T00:00:02Z",
          },
        ],
      },
    });
    renderWorkspace();

    const para = screen.getByText("Readable chat prose uses a zoom-scalable 46rem measure.");
    const pEl = para.closest<HTMLElement>('[role="paragraph"]');
    expect(pEl).not.toBeNull();
    expect(pEl?.style.getPropertyValue("--x-maxWidth")).toBe("46rem");
  });

  it("removes Split from workspace view switcher and renders Walkthrough Chunks & other_files even before walkthrough.md exists", () => {
    seedStores({
      ui: { rightDrawerTab: "artifacts" },
      artifacts: {
        activeArtifactTab: "walkthrough",
        artifacts: {
          artifacts: [],
          walkthrough_plan: {
            git_head: "abc123",
            chunks: [
              {
                id: "chunk-1",
                title: "Updates in src",
                explanation: "Modified auth.py (1 hunk).",
                file_hunks: [{ path: "src/auth.py", hunks: ["+2"] }],
              },
            ],
            other_files: ["src/new_helper.py"],
          },
        },
      },
    });
    renderWorkspace();

    expect(screen.queryByRole("radio", { name: "Chat" })).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Trail" })).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Split" })).not.toBeInTheDocument();

    expect(screen.getByRole("heading", { name: "Walkthrough Chunks" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "src/auth.py (+2)" }));
    expect(mockedActions.jumpToDiffHunk).toHaveBeenCalledWith("src/auth.py", "+2");

    fireEvent.click(screen.getByRole("button", { name: "src/new_helper.py" }));
    expect(mockedActions.jumpToDiffHunk).toHaveBeenCalledWith("src/new_helper.py");
  });

  it("supports right-click file download in Files drawer (not folders) and Download button in ArtifactDrawer", async () => {
    vi.spyOn(workspaceApi, "getWorkspaceTree").mockResolvedValue([
      {
        name: "src",
        path: "src",
        is_dir: true,
        size: 0,
        children: [{ name: "main.py", path: "src/main.py", is_dir: false, size: 42, children: [] }],
      },
    ]);
    const dlFileSpy = vi.spyOn(workspaceApi, "downloadWorkspaceFile").mockResolvedValue(undefined);

    seedStores({ ui: { rightDrawerTab: "files" } });
    renderWorkspace();

    const folderNode = await screen.findByText("src");
    fireEvent.contextMenu(folderNode);
    expect(screen.queryByRole("menuitem", { name: "Download" })).not.toBeInTheDocument();

    const folderItem = screen.getByRole("treeitem", { name: /src/ });
    const toggleBtn = folderItem.querySelector<HTMLButtonElement>("button[data-tree-toggle]");
    if (!toggleBtn) throw new Error("Expected expand button on src tree item");
    fireEvent.click(toggleBtn);

    const fileNode = await screen.findByText("main.py");
    fireEvent.contextMenu(fileNode);
    const dlMenuItem = await screen.findByRole("menuitem", { name: "Download" });
    fireEvent.click(dlMenuItem);
    await waitFor(() => {
      expect(dlFileSpy).toHaveBeenCalledWith("/repo", "src/main.py");
    });

    // Artifacts tab renders explicit Download button and downloads markdown
    const prevCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const prevRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    const createUrlMock = vi.fn().mockReturnValue("blob:art-1");
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: createUrlMock,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    try {
      const clickSpy = vi
        .spyOn(HTMLAnchorElement.prototype, "click")
        .mockImplementation(() => undefined);

      act(() => {
        useArtifactsStore.setState({
          activeArtifactTab: "walkthrough",
          artifacts: {
            artifacts: [
              {
                kind: "walkthrough",
                title: "Walkthrough",
                content: "# Walkthrough\nAll checks passed.",
                updated_at: "2026-12-03T00:00:00Z",
              },
            ],
            walkthrough_plan: null,
          },
        });
        useWorkbenchUiStore.setState({ rightDrawerTab: "artifacts" });
      });

      const artDownloadBtn = await screen.findByRole("button", { name: "Download" });
      fireEvent.click(artDownloadBtn);
      expect(createUrlMock).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
    } finally {
      if (prevCreate) Object.defineProperty(URL, "createObjectURL", prevCreate);
      else Reflect.deleteProperty(URL, "createObjectURL");
      if (prevRevoke) Object.defineProperty(URL, "revokeObjectURL", prevRevoke);
      else Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });

  it("renders narrow Queued message actions (Steer, Edit, Remove) in a wrap-safe layout when composer width is 360px", async () => {
    const callbacks: ResizeObserverCallback[] = [];
    class NarrowResizeObserver {
      private cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
        callbacks.push(cb);
      }
      observe(target: Element) {
        this.cb(
          [{ target, contentRect: { width: 360, height: 180 } as DOMRectReadOnly } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        );
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", NarrowResizeObserver);
    try {
      seedStores({
        sessions: {
          isStreaming: true,
          queuedBySession: {
            "sess-1": [
              {
                id: "q-long",
                content:
                  "This is a very long queued follow-up prompt that must wrap without pushing Steer, Edit, or Remove buttons off-screen",
                pinnedSkills: ["astryx"],
                createdAt: "2026-12-03T00:00:00Z",
              },
            ],
          },
        },
      });
      renderWorkspace();

      await waitFor(() => {
        expect(callbacks.length).toBeGreaterThan(0);
      });

      const steerBtn = screen.getByRole("button", { name: "Steer" });
      const editBtn = screen.getByRole("button", { name: "Edit queued message 1" });
      const removeBtn = screen.getByRole("button", { name: "Remove queued message 1" });
      expect(steerBtn).toBeInTheDocument();
      expect(editBtn).toBeInTheDocument();
      expect(removeBtn).toBeInTheDocument();

      fireEvent.click(steerBtn);
      expect(mockedActions.steerQueuedMessage).toHaveBeenCalledWith("q-long");
      fireEvent.click(editBtn);
      expect(mockedActions.editQueuedMessage).toHaveBeenCalledWith("q-long");
      fireEvent.click(removeBtn);
      expect(mockedActions.removeQueuedMessage).toHaveBeenCalledWith("q-long");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("supports slash command menu (/compact, /plan, /grill-me), context usage popover, and compaction card", async () => {
    seedStores({
      skills: {
        installedSkills: [
          {
            name: "grill-me",
            description: "Design interview",
            scope: "bundled",
            source_label: "Built-in",
            path: "/skills/grill-me/SKILL.md",
            deletable: false,
          },
          {
            name: "verify",
            description: "Evidence verification",
            scope: "bundled",
            source_label: "Built-in",
            path: "/skills/verify/SKILL.md",
            deletable: false,
          },
        ],
      },
      sessions: {
        messages: [
          {
            id: "u-1",
            session_id: "sess-1",
            role: "user",
            content: "Check auth module",
            thinking: "",
            tool_calls: [],
            created_at: "2026-12-03T00:00:00Z",
          },
          {
            id: "a-1",
            session_id: "sess-1",
            role: "assistant",
            content: "Inspected auth module.",
            thinking: "",
            tool_calls: [],
            trace: {
              duration_ms: 500,
              input_tokens: 64000,
              output_tokens: 1600,
              steps: [
                {
                  step_index: 1,
                  duration_ms: 500,
                  input_tokens: 64000,
                  output_tokens: 1600,
                  has_thinking: false,
                  tool_names: [],
                },
              ],
            },
            created_at: "2026-12-03T00:00:01Z",
          },
          {
            id: "c-1",
            session_id: "sess-1",
            role: "assistant",
            content: "## 세션 목표 (Session Intent)\nauth 모듈 분석",
            thinking: "",
            tool_calls: [],
            compaction: {
              before_tokens: 65600,
              after_tokens: 1400,
              compacted_messages: 2,
              focus: "auth",
            },
            created_at: "2026-12-03T00:00:02Z",
          },
          {
            id: "u-2",
            session_id: "sess-1",
            role: "user",
            content: "Continue refactor",
            thinking: "",
            tool_calls: [],
            created_at: "2026-12-03T00:00:03Z",
          },
        ],
      },
    });
    renderWorkspace();

    // Context usage meter hides below 60% and renders once >= 60%, plus renders compacted boundary card
    expect(screen.getByText("Context Compacted")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Context \d+%/i })).not.toBeInTheDocument();
    act(() => {
      useAgentStore.setState((s) => ({
        settings: { ...s.settings, contextWindow: 2000 },
      }));
    });
    const ctxBtn = await screen.findByRole("button", { name: /Context \d+%/i });
    expect(ctxBtn).toBeInTheDocument();
    fireEvent.click(ctxBtn);
    const compactBtn = await screen.findByRole("button", { name: "Compact (/compact)" });
    fireEvent.click(compactBtn);
    expect(mockedActions.compactSession).toHaveBeenCalledTimes(1);

    // Typing "/" opens slash command menu with /compact, /plan, and enabled skills (/grill-me, /verify)
    const input = screen.getByRole("textbox", { name: "Message input" });
    input.textContent = "/";
    fireEvent.input(input);
    expect(await screen.findByText("/compact [focus]")).toBeInTheDocument();
    expect(screen.getByText("/plan [task]")).toBeInTheDocument();
    expect(screen.getByText("/grill-me")).toBeInTheDocument();
    expect(screen.getByText("/verify")).toBeInTheDocument();

    // Typing chained slash "/plan /ve" offers only remaining skill match "/verify"
    input.textContent = "/plan /ve";
    fireEvent.input(input);
    expect(screen.getByText("/verify")).toBeInTheDocument();
    expect(screen.queryByText("/plan [task]")).not.toBeInTheDocument();

    // Selecting /plan arms one-shot Plan token without mutating session permission mode
    input.textContent = "/";
    fireEvent.input(input);
    fireEvent.click(await screen.findByText("/plan [task]"));
    expect(mockedActions.setMode).not.toHaveBeenCalled();
    expect(await screen.findByText("Plan · Review plan before execution")).toBeInTheDocument();

    // Submitting next prompt consumes one-shot explicitMode="plan" and clears chip
    input.textContent = "Refactor auth";
    fireEvent.input(input);
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
    expect(mockedActions.sendMessage).toHaveBeenCalledWith("Refactor auth", undefined, {
      explicitMode: "plan",
    });
    expect(screen.queryByText("Plan · Review plan before execution")).not.toBeInTheDocument();

    // Submitting "/grill-me 로그인 구조 정리해줘" forwards full prompt to sendMessage uniformly
    input.textContent = "/grill-me 로그인 구조 정리해줘";
    fireEvent.input(input);
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
    expect(mockedActions.sendMessage).toHaveBeenCalledWith("/grill-me 로그인 구조 정리해줘");
  });
});
