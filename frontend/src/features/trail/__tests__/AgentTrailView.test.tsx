import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ColorModeProvider } from "@/shared/colorMode";
import type { ChatMessage, Session } from "@/features/sessions";
import type { WorkspaceInfo } from "@/features/workspace";
import { useTrailStore } from "../store";
import { AgentTrailView, type AgentTrailViewProps } from "../components/AgentTrailView";

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: "sess-1",
    title: "Refactor auth & tests",
    workspace_path: "/repo",
    mode: "auto",
    status: "idle",
    pending_interrupt: null,
    created_at: "2026-12-11T00:00:00Z",
    updated_at: "2026-12-11T00:00:00Z",
    ...overrides,
  };
}

function makeMessages(): ChatMessage[] {
  return [
    {
      id: "u1",
      session_id: "sess-1",
      role: "user",
      content: "auth.py를 수정하고 테스트를 실행해줘",
      thinking: "",
      tool_calls: [],
      created_at: "2026-12-11T00:00:00Z",
    },
    {
      id: "a1",
      session_id: "sess-1",
      role: "assistant",
      content: "수정 및 검증을 완료했습니다.",
      thinking: "Inspecting auth.py and running tests",
      tool_calls: [
        {
          id: "tc-guard",
          name: "grep",
          args: { pattern: "配置文件" },
          output: "Tool `grep` rejected: pattern contains unexpected Chinese (CJK Han) characters (`配置文件`).",
          status: "error",
          duration_ms: 5,
        },
        {
          id: "tc-read",
          name: "read_file",
          args: { file_path: "/repo/backend/app/domains/agent/auth.py" },
          output: "def check(): return True",
          status: "success",
          duration_ms: 40,
        },
        {
          id: "tc-edit",
          name: "edit_file",
          args: {
            file_path: "/repo/backend/app/domains/agent/auth.py",
            old_string: "old_check",
            new_string: "new_check",
          },
          output: "Updated auth.py",
          status: "success",
          duration_ms: 600,
        },
        {
          id: "tc-sub",
          name: "task",
          args: { subagent_type: "research", description: "Check auth callers" },
          output: "All callers valid",
          status: "success",
          duration_ms: 150,
        },
        {
          id: "tc-sub-read",
          name: "read_file",
          parent_id: "tc-sub",
          args: { file_path: "/repo/backend/app/domains/agent/router.py" },
          output: "router calls check()",
          status: "success",
          duration_ms: 25,
        },
      ],
      verification_stamp: "passed",
      trace: {
        duration_ms: 1000,
        input_tokens: 1200,
        output_tokens: 180,
        steps: [
          {
            step_index: 1,
            duration_ms: 420,
            input_tokens: 700,
            output_tokens: 80,
            has_thinking: true,
            tool_names: ["read_file"],
            tool_call_ids: ["tc-read"],
          },
          {
            step_index: 2,
            duration_ms: 580,
            input_tokens: 500,
            output_tokens: 100,
            has_thinking: true,
            tool_names: ["edit_file", "task"],
            tool_call_ids: ["tc-edit", "tc-sub"],
          },
        ],
      },
      created_at: "2026-12-11T00:00:02Z",
    },
  ];
}

function makeTrailProps(overrides: Partial<AgentTrailViewProps> = {}): AgentTrailViewProps {
  const wsInfo: WorkspaceInfo = {
    path: "/repo",
    name: "repo",
    is_git_repo: true,
    branch: "main",
  };
  return {
    workspacePath: "/repo",
    workspaceInfo: wsInfo,
    activeProjectId: "proj-1",
    activeSession: makeSession(),
    messages: makeMessages(),
    turnDurationsMs: { a1: 1000 },
    streamingAssistant: null,
    isStreaming: false,
    mode: "auto",
    streamError: null,
    isRightDrawerOpen: false,
    installedSkills: [],
    onCloseRightDrawer: vi.fn(),
    onJumpToDiff: vi.fn(),
    ...overrides,
  };
}

function renderTrail(props: AgentTrailViewProps) {
  return render(
    <ColorModeProvider>
      <AgentTrailView {...props} />
    </ColorModeProvider>,
  );
}

describe("AgentTrailView flat observability waterfall & inspector", () => {
  beforeEach(() => {
    useTrailStore.getState().reset();
  });

  it("renders 1-line summary toolbar, flat waterfall spans, and excludes KPI grid cards or aviation text", () => {
    renderTrail(makeTrailProps());

    expect(screen.getByLabelText("Execution waterfall")).toBeInTheDocument();

    // Summary telemetry + Slowest button in toolbar (zero 4-up KPI cards or stepper)
    expect(screen.getByRole("button", { name: /Slowest:/ })).toBeInTheDocument();
    expect(screen.queryByText(/운항|관제|비행|연료|Waypoint/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "프롬프트 보기" })).not.toBeInTheDocument();

    // Flat waterfall spans without normal-row 'Done'/'success' pills
    expect(screen.getByText("Turn 1")).toBeInTheDocument();
    expect(screen.getAllByText("Step 1 · Read (read_file)").length).toBeGreaterThan(0);
    expect(screen.getByText("edit_file")).toBeInTheDocument();
    expect(screen.getByText("subagent · research")).toBeInTheDocument();
    expect(screen.getByText("[LanguageGuard] grep")).toBeInTheDocument();
    expect(screen.getByText("Subagent tool calls (1)")).toBeInTheDocument();
    expect(screen.queryByText("success")).not.toBeInTheDocument();
  });

  it("filters spans via Span filter and toggles latest vs all Turn scope", () => {
    const secondTurn: ChatMessage[] = [
      ...makeMessages(),
      {
        id: "u2",
        session_id: "sess-1",
        role: "user",
        content: "Second check request",
        thinking: "",
        tool_calls: [],
        created_at: "2026-12-11T00:01:00Z",
      },
      {
        id: "a2",
        session_id: "sess-1",
        role: "assistant",
        content: "Second turn done",
        thinking: "",
        tool_calls: [],
        created_at: "2026-12-11T00:01:02Z",
      },
    ];
    renderTrail(makeTrailProps({ messages: secondTurn }));

    expect(screen.getByText("Turn 1")).toBeInTheDocument();
    expect(screen.getByText("Turn 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Latest" }));
    expect(screen.queryByText("Turn 1")).not.toBeInTheDocument();
    expect(screen.getByText("Turn 2")).toBeInTheDocument();

    fireEvent.click(within(screen.getByLabelText("Turn scope")).getByRole("radio", { name: "All" }));
    expect(screen.getByText("Turn 1")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Subagents" }));
    expect(screen.getByText("subagent · research")).toBeInTheDocument();
    expect(screen.queryByText("edit_file")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Issues" }));
    expect(screen.getByText("[LanguageGuard] grep")).toBeInTheDocument();
    expect(screen.queryByText("subagent · research")).not.toBeInTheDocument();
  });

  it("opens flat TrailInspectorPanel on edit_file diff, Prompt, and Inspect issues", async () => {
    renderTrail(
      makeTrailProps({
        streamError: "upstream 502 gateway timeout",
      }),
    );

    // Click edit_file span row -> opens flat inspector with patch preview
    fireEvent.click(screen.getByText("edit_file"));
    const inspector = await screen.findByLabelText("Trail step inspector");
    expect(inspector).toBeInTheDocument();
    expect(screen.getByText(/Patch preview/)).toBeInTheDocument();
    expect(inspector.textContent).toContain("old_check");
    expect(inspector.textContent).toContain("new_check");
    expect(inspector.textContent).not.toContain("1. 입력");

    // Prompt button switches to Prompt view and toggles closed when clicked again
    fireEvent.click(screen.getByRole("button", { name: "Prompt" }));
    expect(await screen.findByLabelText("Trail step inspector")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Prompt" }));
    await waitFor(() => {
      expect(screen.queryByLabelText("Trail step inspector")).not.toBeInTheDocument();
    });

    // Guardrail + failed tool share tc-guard (deduplicated -> 1), plus streamError (1) = 2 issues total
    const issuesBtn = screen.getByRole("button", { name: /Inspect issues/ });
    fireEvent.click(issuesBtn);
    const issuesInspector = await screen.findByLabelText("Trail step inspector");
    expect(issuesInspector).toBeInTheDocument();
    expect(screen.getByText(/LanguageGuard blocked/)).toBeInTheDocument();
    expect(issuesInspector.textContent).toContain("upstream 502 gateway timeout");
  });

  it("shows clean idle empty state when session has no runs", () => {
    renderTrail(
      makeTrailProps({
        messages: [],
        turnDurationsMs: {},
      }),
    );

    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.getByText("No execution trace yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Slowest:/ })).not.toBeInTheDocument();
  });
});
