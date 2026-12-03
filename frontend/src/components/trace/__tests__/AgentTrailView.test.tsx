import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "../../../api/client";
import { defaultThemeSlug, themes } from "../../../astryx-themes";
import {
  WorkspaceProvider,
  type TrailCameraState,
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
            args: {
              file_path: "/backend/app/domains/agent/auth.py",
              old_string: "return True",
              new_string: "return bool(token)",
            },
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
              thinking: "Step 1: inspect auth.py",
              tool_names: ["grep", "read_file"],
              tool_call_ids: ["tc-1", "tc-2"],
            },
            {
              step_index: 2,
              duration_ms: 260,
              input_tokens: 310,
              output_tokens: 50,
              has_thinking: true,
              thinking: "Step 2: patch auth.py and run pytest",
              tool_names: ["edit_file", "execute"],
              tool_call_ids: ["tc-3", "tc-4"],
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
    composerDraft: "",
    trailFocusNode: null,
    rightDrawerTab: null,
    activeArtifactTab: "walkthrough",
    streamError: null,
    treeRevision: 0,
    ...stateOverrides,
  };

  let savedCam: TrailCameraState | null = null;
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
    setComposerDraft: vi.fn(),
    dismissStreamError: vi.fn(),
    getTrailCamera: vi.fn(() => savedCam),
    saveTrailCamera: vi.fn((_sid, cam) => {
      savedCam = cam;
    }),
    focusTrailNode: vi.fn(),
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

  it("renders sequential execution DAG, unfolds steps, opens Diff on edited file, and places guardrail banners at top of Timeline", () => {
    const jumpToDiffHunk = vi.fn().mockResolvedValue(undefined);
    const ctx = makeTrailContext({}, { jumpToDiffHunk });

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <WorkspaceProvider initialValue={ctx}>
          <AgentTrailView />
        </WorkspaceProvider>
      </Theme>,
    );

    expect(screen.getByText("1턴 · 2스텝")).toBeInTheDocument();
    expect(screen.getAllByText("610 in / 95 out tok").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("가드 차단 1")).toBeInTheDocument();
    expect(screen.queryByText(/L&L Export/i)).not.toBeInTheDocument();

    // Sequential execution DAG cards render left-to-right
    expect(screen.getByText("Turn 1 · 요청")).toBeInTheDocument();
    expect(screen.getByText("Step 1 · 코드 탐색 (2건)")).toBeInTheDocument();
    expect(screen.getByText("Step 2 · 파일 수정 (auth.py)")).toBeInTheDocument();
    expect(screen.getByText("검증 통과 · 답변 완료")).toBeInTheDocument();

    // Blocked Step 1 auto-unfolds so the guardrail row is immediately visible
    expect(screen.getByText("[LanguageGuard] grep 차단")).toBeInTheDocument();

    // Unfold Step 2 and click Diff badge on edit_file -> opens Diff drawer
    fireEvent.click(
      screen.getByRole("button", { name: "Unfold steps for Step 2 · 파일 수정 (auth.py)" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Inspect diff for backend/app/domains/agent/auth.py" }),
    );
    expect(jumpToDiffHunk).toHaveBeenCalledWith("backend/app/domains/agent/auth.py");

    // Switch to Timeline tab -> guardrail Banner appears ABOVE Model Inference Steps
    fireEvent.click(screen.getByRole("radio", { name: "Timeline" }));
    const bannerTitle = screen.getByText("LanguageGuard intercepted grep");
    const stepsHeading = screen.getByText("Model Inference Steps");
    expect(
      bannerTitle.compareDocumentPosition(stepsHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText("Step 1 → grep, read_file")).toBeInTheDocument();
  });

  it("opens resizable 3-stage Input/Reasoning/Output inspector with inline edit_file diff preview", async () => {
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

    const ctx = makeTrailContext();
    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <WorkspaceProvider initialValue={ctx}>
          <AgentTrailView />
        </WorkspaceProvider>
      </Theme>,
    );

    // 1. Guardrail block shows structured 1. 입력 (Input) + 2. 출력 (Output) + resize handle
    fireEvent.click(screen.getByRole("button", { name: "Inspect [LanguageGuard] grep 차단" }));
    const inspector = screen.getByRole("region", { name: "Trail step inspector" });
    expect(screen.getByRole("separator", { name: "Resize trail inspector" })).toBeInTheDocument();
    expect(inspector).toHaveTextContent("1. 입력 (Input)");
    expect(inspector).toHaveTextContent("2. 출력 (Output)");
    expect(inspector).toHaveTextContent("pattern contains unexpected Chinese (CJK Han)");
    expect(inspector).toHaveTextContent("配置文件");

    // 2. Step 2 reasoning shows 1. 입력 컨텍스트 -> 2. 추론 과정 (<think>) -> 3. 출력 결정 + drill-down into edit_file diff
    fireEvent.click(
      screen.getByRole("button", { name: "Unfold steps for Step 2 · 파일 수정 (auth.py)" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Inspect Step 2 추론 및 입출력 요약" }));
    expect(inspector).toHaveTextContent("1. 입력 컨텍스트 (Input)");
    expect(inspector).toHaveTextContent("2. 추론 과정 (<think>)");
    expect(inspector).toHaveTextContent("Step 2: patch auth.py and run pytest");
    expect(inspector).toHaveTextContent("3. 출력 결정 (Output)");

    // Drill down from Step 2 -> edit_file tool detail -> inline unified diff preview!
    fireEvent.click(
      screen.getByRole("button", {
        name: "Inspect edit_file · backend/app/domains/agent/auth.py",
      }),
    );
    expect(inspector).toHaveTextContent("수정 코드 비교 (- 이전 / + 변경)");
    expect(inspector).toHaveTextContent("-return True");
    expect(inspector).toHaveTextContent("+return bool(token)");

    // 3. Prompt button shows User Prompt + System Prompt
    fireEvent.click(screen.getByRole("button", { name: "Prompt" }));
    expect(inspector).toHaveTextContent("auth.py를 점검하고 수정해줘");
    await waitFor(() => {
      expect(inspector).toHaveTextContent("## Auto mode");
    });
    expect(inspector).toHaveTextContent("Fast read-only explorer.");

    // 4. Inspect Issues opens guardrail breakdown
    fireEvent.click(screen.getByRole("button", { name: /Inspect Issues/ }));
    expect(inspector).toHaveTextContent("차단 및 오류 내역");
  });

  it("EMPIRICAL PROOF: preserves user zoom & pan across live streaming steps and turn completion with 0 stage remounts", () => {
    const baseCtx = makeTrailContext({
      isStreaming: true,
      messages: [
        {
          id: "u-zoom",
          session_id: "sess-trace",
          role: "user",
          content: "Inspect and test auth.py",
          thinking: "",
          tool_calls: [],
          created_at: "2026-11-28T05:00:00Z",
        },
      ],
      streamingAssistant: {
        content: "",
        thinking: "Reading auth.py...",
        startedAtMs: Date.now() - 1500,
        steps: [
          {
            step_index: 1,
            duration_ms: 120,
            input_tokens: 200,
            output_tokens: 30,
            has_thinking: true,
            tool_names: ["read_file"],
            tool_call_ids: ["tc-r1"],
          },
        ],
        toolCalls: [
          {
            id: "tc-r1",
            name: "read_file",
            args: { file_path: "/backend/app/auth.py" },
            output: "",
            status: "running",
          },
        ],
      },
    });

    const { container, rerender } = render(
      <Theme theme={themes[defaultThemeSlug]}>
        <WorkspaceProvider initialValue={baseCtx}>
          <AgentTrailView />
        </WorkspaceProvider>
      </Theme>,
    );

    const svgBefore = container.querySelector("svg.at-world-svg");
    expect(svgBefore).not.toBeNull();
    expect(screen.getByRole("button", { name: "실시간 추적 ON" })).toBeInTheDocument();

    // User zooms in twice -> auto-follow disengages ("화면 고정됨") and camera locks
    const zoomInBtn = screen.getByRole("button", { name: "Zoom in" });
    fireEvent.click(zoomInBtn);
    fireEvent.click(zoomInBtn);

    expect(screen.getByRole("button", { name: "화면 고정됨" })).toBeInTheDocument();
    const worldBefore = container.querySelector("g.at-world");
    const lockedTransform = worldBefore?.getAttribute("transform");
    expect(lockedTransform).toBeTruthy();
    const lockedZoomBadge = screen.getByText(/^\d+%$/).textContent;
    expect(Number.parseInt(lockedZoomBadge ?? "0", 10)).toBeGreaterThan(100);

    // Step 2 arrives with fresh actions object literal (simulating parent re-render)
    const step2Ctx: WorkspaceContextValue = {
      ...baseCtx,
      actions: { ...baseCtx.actions },
      state: {
        ...baseCtx.state,
        streamingAssistant: {
          content: "Finishing verification...",
          thinking: "Running pytest...",
          startedAtMs: Date.now() - 2500,
          steps: [
            ...(baseCtx.state.streamingAssistant?.steps ?? []),
            {
              step_index: 2,
              duration_ms: 180,
              input_tokens: 260,
              output_tokens: 40,
              has_thinking: true,
              tool_names: ["execute"],
              tool_call_ids: ["tc-e1"],
            },
          ],
          toolCalls: [
            {
              id: "tc-r1",
              name: "read_file",
              args: { file_path: "/backend/app/auth.py" },
              output: "ok",
              status: "success",
            },
            {
              id: "tc-e1",
              name: "execute",
              args: { command: "pytest -q" },
              output: "",
              status: "running",
            },
          ],
        },
      },
    };
    rerender(
      <Theme theme={themes[defaultThemeSlug]}>
        <WorkspaceProvider initialValue={step2Ctx}>
          <AgentTrailView />
        </WorkspaceProvider>
      </Theme>,
    );

    // Turn finishes completely (isStreaming -> false, completed message persisted)
    const doneCtx = makeTrailContext({}, baseCtx.actions);
    rerender(
      <Theme theme={themes[defaultThemeSlug]}>
        <WorkspaceProvider initialValue={doneCtx}>
          <AgentTrailView />
        </WorkspaceProvider>
      </Theme>,
    );

    // Quantitative proof: 0 SVG remounts, 0% zoom change, 0px pan transform drift
    expect(container.querySelector("svg.at-world-svg")).toBe(svgBefore);
    expect(screen.getByText(/^\d+%$/).textContent).toBe(lockedZoomBadge);
    expect(container.querySelector("g.at-world")?.getAttribute("transform")).toBe(lockedTransform);
  });

  it("EMPIRICAL PROOF: deduplicates streamError into 1 dismissible Composer banner (standalone) and 0 banners in Split embed", () => {
    const dismissStreamError = vi.fn();
    const errText = "Upstream 502 Bad Gateway timeout";
    const standaloneCtx = makeTrailContext(
      { streamError: errText },
      { dismissStreamError },
    );

    const { container, rerender } = render(
      <Theme theme={themes[defaultThemeSlug]}>
        <WorkspaceProvider initialValue={standaloneCtx}>
          <AgentTrailView />
        </WorkspaceProvider>
      </Theme>,
    );

    // Standalone Trail renders exactly 1 error Banner (in Composer), not duplicate Trail banners
    const errorBanners = container.querySelectorAll('.astryx-banner[data-status="error"]');
    expect(errorBanners).toHaveLength(1);
    expect(errorBanners[0]).toHaveTextContent(errText);
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(dismissStreamError).toHaveBeenCalledTimes(1);

    // Embedded in Split view -> 0 error Banners inside AgentTrailView (Chat pane owns the single Composer)
    rerender(
      <Theme theme={themes[defaultThemeSlug]}>
        <WorkspaceProvider initialValue={standaloneCtx}>
          <AgentTrailView embeddedInSplit />
        </WorkspaceProvider>
      </Theme>,
    );
    expect(container.querySelectorAll('.astryx-banner[data-status="error"]')).toHaveLength(0);
  });
});
