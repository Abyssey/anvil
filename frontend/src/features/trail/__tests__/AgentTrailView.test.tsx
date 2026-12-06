import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { projectsApi } from "@/features/workspace";
import { Composer, useSessionsStore, type ChatMessage, type Session, type StreamingAssistantDraft } from "@/features/sessions";
import { resetAllStores } from "@/app/orchestration/workbenchActions";
import { agentApi } from "@/features/agent";
import { AgentTrailView, type AgentTrailViewProps } from "../components/AgentTrailView";

const BASE_SESSION: Session = {
  id: "sess-trace",
  project_id: "proj-1",
  title: "Refactor auth flow",
  workspace_path: "/work/repo",
  mode: "auto",
  status: "idle",
  pending_interrupt: null,
  created_at: "2026-11-28T05:00:00Z",
  updated_at: "2026-11-28T05:00:05Z",
};

const COMPLETED_MESSAGES: ChatMessage[] = [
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
];

function makeTrailProps(overrides: Partial<AgentTrailViewProps> = {}): AgentTrailViewProps {
  return {
    workspacePath: "/work/repo",
    workspaceInfo: { path: "/work/repo", name: "repo", is_git_repo: true, branch: "main" },
    activeProjectId: "proj-1",
    activeSession: BASE_SESSION,
    messages: COMPLETED_MESSAGES,
    turnDurationsMs: {},
    streamingAssistant: null,
    isStreaming: false,
    mode: "auto",
    streamError: null,
    isRightDrawerOpen: false,
    trailFocusNode: null,
    pinnedSkills: [],
    installedSkills: [],
    fetchProjectMemory: projectsApi.getProjectMemory,
    onCloseRightDrawer: vi.fn(),
    onJumpToDiff: vi.fn(),
    ...overrides,
  };
}

describe("AgentTrailView", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetAllStores();
  });

  it("renders sequential execution DAG, unfolds steps, opens Diff on edited file, and places guardrail banners at top of Timeline", () => {
    const onJumpToDiff = vi.fn();
    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <AgentTrailView {...makeTrailProps({ onJumpToDiff })} />
      </Theme>,
    );

    expect(screen.getByText("1턴 · 2스텝")).toBeInTheDocument();
    expect(screen.getAllByText("610 in / 95 out tok").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("가드 차단 1")).toBeInTheDocument();
    expect(screen.queryByText(/L&L Export/i)).not.toBeInTheDocument();

    expect(screen.getByText("Turn 1 · 요청")).toBeInTheDocument();
    expect(screen.getByText("Step 1 · 코드 탐색 (2건)")).toBeInTheDocument();
    expect(screen.getByText("Step 2 · 파일 수정 (auth.py)")).toBeInTheDocument();
    expect(screen.getByText("검증 통과 · 답변 완료")).toBeInTheDocument();

    expect(screen.getByText("[LanguageGuard] grep 차단")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Unfold steps for Step 2 · 파일 수정 (auth.py)" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Inspect diff for backend/app/domains/agent/auth.py" }),
    );
    expect(onJumpToDiff).toHaveBeenCalledWith("backend/app/domains/agent/auth.py");

    fireEvent.click(screen.getByRole("radio", { name: "Timeline" }));
    const bannerTitle = screen.getByText("LanguageGuard intercepted grep");
    const stepsHeading = screen.getByText("Model Inference Steps");
    expect(
      bannerTitle.compareDocumentPosition(stepsHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText("Step 1 → grep, read_file")).toBeInTheDocument();
  });

  it("opens resizable 3-stage Input/Reasoning/Output inspector with inline edit_file diff preview", async () => {
    vi.spyOn(agentApi, "getPromptPreview").mockResolvedValue({
      workspace_path: "/work/repo",
      mode: "auto",
      base_guidance: "You are Anvil.",
      mode_prompt: "## Auto mode",
      assembled_system_prompt: "You are Anvil.\n\n## Auto mode\nWorkspace: /work/repo",
      repo_agents_md: "# Project Rules\nUse Astryx.",
      memory_template: "<agent_memory>{agent_memory}</agent_memory>",
      subagent_prompts: { explorer: "Fast read-only explorer." },
    });
    vi.spyOn(projectsApi, "getProjectMemory").mockResolvedValue({
      project_id: "proj-1",
      content: "Keep DDD boundaries.",
      updated_at: null,
      has_repo_agents_md: true,
      max_bytes: 8192,
    });

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <AgentTrailView {...makeTrailProps()} />
      </Theme>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Inspect [LanguageGuard] grep 차단" }));
    const inspector = screen.getByRole("region", { name: "Trail step inspector" });
    expect(screen.getByRole("separator", { name: "Resize trail inspector" })).toBeInTheDocument();
    expect(inspector).toHaveTextContent("1. 입력 (Input)");
    expect(inspector).toHaveTextContent("2. 출력 (Output)");
    expect(inspector).toHaveTextContent("pattern contains unexpected Chinese (CJK Han)");
    expect(inspector).toHaveTextContent("配置文件");

    fireEvent.click(
      screen.getByRole("button", { name: "Unfold steps for Step 2 · 파일 수정 (auth.py)" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Inspect Step 2 추론 및 입출력 요약" }));
    expect(inspector).toHaveTextContent("1. 입력 컨텍스트 (Input)");
    expect(inspector).toHaveTextContent("2. 추론 과정 (<think>)");
    expect(inspector).toHaveTextContent("Step 2: patch auth.py and run pytest");
    expect(inspector).toHaveTextContent("3. 출력 결정 (Output)");

    fireEvent.click(
      screen.getByRole("button", {
        name: "Inspect edit_file · backend/app/domains/agent/auth.py",
      }),
    );
    expect(inspector).toHaveTextContent("수정 코드 비교 (- 이전 / + 변경)");
    expect(inspector).toHaveTextContent("-return True");
    expect(inspector).toHaveTextContent("+return bool(token)");

    fireEvent.click(screen.getByRole("button", { name: "Prompt" }));
    expect(inspector).toHaveTextContent("auth.py를 점검하고 수정해줘");
    await waitFor(() => {
      expect(inspector).toHaveTextContent("## Auto mode");
    });
    expect(inspector).toHaveTextContent("Fast read-only explorer.");

    fireEvent.click(screen.getByRole("button", { name: /Inspect Issues/ }));
    expect(inspector).toHaveTextContent("차단 및 오류 내역");
  });

  it("EMPIRICAL PROOF: preserves user zoom & pan across live streaming steps and turn completion with 0 stage remounts", () => {
    const uMsg: ChatMessage = {
      id: "u-zoom",
      session_id: "sess-trace",
      role: "user",
      content: "Inspect and test auth.py",
      thinking: "",
      tool_calls: [],
      created_at: "2026-11-28T05:00:00Z",
    };
    const step1Draft: StreamingAssistantDraft = {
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
    };

    const propsStep1 = makeTrailProps({
      isStreaming: true,
      messages: [uMsg],
      streamingAssistant: step1Draft,
    });
    const { container, rerender } = render(
      <Theme theme={themes[defaultThemeSlug]}>
        <AgentTrailView {...propsStep1} />
      </Theme>,
    );

    const svgBefore = container.querySelector("svg.at-world-svg");
    expect(svgBefore).not.toBeNull();
    expect(screen.getByRole("button", { name: "실시간 추적 ON" })).toBeInTheDocument();

    const zoomInBtn = screen.getByRole("button", { name: "Zoom in" });
    fireEvent.click(zoomInBtn);
    fireEvent.click(zoomInBtn);

    expect(screen.getByRole("button", { name: "화면 고정됨" })).toBeInTheDocument();
    const worldBefore = container.querySelector("g.at-world");
    const lockedTransform = worldBefore?.getAttribute("transform");
    expect(lockedTransform).toBeTruthy();
    const lockedZoomBadge = screen.getByText(/^\d+%$/).textContent;
    expect(Number.parseInt(lockedZoomBadge ?? "0", 10)).toBeGreaterThan(100);

    const propsStep2 = makeTrailProps({
      isStreaming: true,
      messages: [uMsg],
      streamingAssistant: {
        content: "Finishing verification...",
        thinking: "Running pytest...",
        startedAtMs: Date.now() - 2500,
        steps: [
          ...(step1Draft.steps ?? []),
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
    });
    rerender(
      <Theme theme={themes[defaultThemeSlug]}>
        <AgentTrailView {...propsStep2} />
      </Theme>,
    );

    rerender(
      <Theme theme={themes[defaultThemeSlug]}>
        <AgentTrailView {...makeTrailProps()} />
      </Theme>,
    );

    expect(container.querySelector("svg.at-world-svg")).toBe(svgBefore);
    expect(screen.getByText(/^\d+%$/).textContent).toBe(lockedZoomBadge);
    expect(container.querySelector("g.at-world")?.getAttribute("transform")).toBe(lockedTransform);
  });

  it("EMPIRICAL PROOF: deduplicates streamError into 1 dismissible Composer banner in Trail view", () => {
    const errText = "Upstream 502 Bad Gateway timeout";
    useSessionsStore.setState({ activeSession: BASE_SESSION, streamError: errText });
    const composerNode = (
      <Composer
        onSetMode={vi.fn().mockResolvedValue(undefined)}
        onSendMessage={vi.fn().mockResolvedValue(undefined)}
        onEnqueueMessage={vi.fn().mockResolvedValue(undefined)}
        onSteerMessage={vi.fn().mockResolvedValue(undefined)}
        onSteerQueuedMessage={vi.fn().mockResolvedValue(undefined)}
        onSendQueuedMessageNow={vi.fn().mockResolvedValue(undefined)}
        onEditQueuedMessage={vi.fn()}
        onRemoveQueuedMessage={vi.fn()}
        onStopStream={vi.fn()}
        onResumeInterrupt={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const { container } = render(
      <Theme theme={themes[defaultThemeSlug]}>
        <AgentTrailView {...makeTrailProps({ streamError: errText, footerContent: composerNode })} />
      </Theme>,
    );

    const errorBanners = container.querySelectorAll('.astryx-banner[data-status="error"]');
    expect(errorBanners).toHaveLength(1);
    expect(errorBanners[0]).toHaveTextContent(errText);
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(useSessionsStore.getState().streamError).toBeNull();
  });

  it("hides 0-turn metrics, floating canvas dock, and minimap on idle empty sessions, and moves camera/unfold controls into .at-hud-dock when active", () => {
    const { container, rerender } = render(
      <Theme theme={themes[defaultThemeSlug]}>
        <AgentTrailView
          {...makeTrailProps({
            activeSession: { ...BASE_SESSION, status: "idle" },
            messages: [],
            turnDurationsMs: {},
            streamingAssistant: null,
            isStreaming: false,
          })}
        />
      </Theme>,
    );

    expect(screen.getByText("실행 대기 중")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Prompt" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Pipeline" })).toBeInTheDocument();
    expect(screen.queryByText("0턴 · 0스텝")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Zoom in" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "모두 펼치기" })).not.toBeInTheDocument();
    const minimap = container.querySelector(".at-minimap") as HTMLElement | null;
    expect(minimap?.style.display).toBe("none");

    rerender(
      <Theme theme={themes[defaultThemeSlug]}>
        <AgentTrailView {...makeTrailProps()} />
      </Theme>,
    );

    const hudDock = container.querySelector(".at-hud-dock") as HTMLElement | null;
    expect(hudDock).not.toBeNull();
    expect(hudDock?.querySelector('button[aria-label="Zoom in"]')).not.toBeNull();
    expect(hudDock?.querySelector('button[aria-label="Zoom out"]')).not.toBeNull();
    expect(hudDock?.querySelector('button[aria-label="모두 펼치기"]')).not.toBeNull();
    expect(hudDock?.querySelector('button[aria-label="Toggle minimap"]')).not.toBeNull();

    // Clicking zoom % button inside HUD resets via fit() and re-enables auto-follow cleanly via follow toggle
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByRole("button", { name: "화면 고정됨" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^\d+%$/ }));
    fireEvent.click(screen.getByRole("button", { name: "화면 고정됨" }));
    expect(screen.getByRole("button", { name: "실시간 추적 ON" })).toBeInTheDocument();
  });
});
