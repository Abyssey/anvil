import { describe, expect, it } from "vitest";
import type { ChatMessage, Session } from "@/features/sessions";
import type { WorkspaceInfo } from "@/features/workspace";
import {
  boardEdges,
  boardLayout,
  buildAgentTrailBoard,
  buildEditToolDiffPreview,
  collectTrailIssues,
  deriveSessionTrace,
} from "../trace";

describe("sessionTrace pure selectors and sequential AgentTrail DAG builder", () => {
  const sampleMessages: ChatMessage[] = [
    {
      id: "u-1",
      session_id: "s-1",
      role: "user",
      content: "service.py 버전을 올리고 테스트해줘",
      thinking: "",
      tool_calls: [],
      created_at: "2026-11-28T05:00:00Z",
    },
    {
      id: "a-1",
      session_id: "s-1",
      role: "assistant",
      content: "업데이트 및 검증을 완료했습니다.",
      thinking: "Inspecting service and delegating review.",
      tool_calls: [
        {
          id: "tc-grep-bad",
          name: "grep",
          args: { pattern: "配置文件" },
          output:
            "Tool `grep` rejected: pattern contains unexpected Chinese (CJK Han) characters (`配置文件`).",
          status: "error",
          duration_ms: 2,
        },
        {
          id: "tc-read",
          name: "read_file",
          args: { file_path: "/backend/app/domains/agent/service.py" },
          output: "def version(): return 'v1' # sk-live-secret-123456789",
          status: "success",
          duration_ms: 8,
        },
        {
          id: "tc-edit",
          name: "edit_file",
          args: {
            file_path: "/backend/app/domains/agent/service.py",
            old_string: "v1",
            new_string: "v2",
          },
          output: "Updated /backend/app/domains/agent/service.py",
          status: "success",
          duration_ms: 14,
        },
        {
          id: "tc-task",
          name: "task",
          args: {
            subagent_type: "reviewer",
            description: "Review service.py diff sk-live-secret-123456789",
          },
          output: "[Nit] Looks clean.",
          status: "success",
          duration_ms: 180,
        },
        {
          id: "tc-sub-read",
          name: "read_file",
          args: { file_path: "/tests/unit/test_service.py" },
          output: "def test_version(): ...",
          status: "success",
          subagent: "reviewer",
          parent_id: "tc-task",
          duration_ms: 6,
        },
        {
          id: "tc-verify",
          name: "execute",
          args: { command: "pytest -q" },
          output: "12 passed",
          status: "success",
          duration_ms: 420,
        },
      ],
      checkpoint_id: "ckpt-001",
      changed_files: ["backend/app/domains/agent/service.py"],
      verification_stamp: "passed",
      trace: {
        duration_ms: 620,
        input_tokens: 940,
        output_tokens: 150,
        steps: [
          {
            step_index: 1,
            duration_ms: 210,
            input_tokens: 300,
            output_tokens: 50,
            has_thinking: true,
            thinking: "Step 1: search config patterns",
            tool_names: ["grep"],
            tool_call_ids: ["tc-grep-bad"],
          },
          {
            step_index: 2,
            duration_ms: 240,
            input_tokens: 320,
            output_tokens: 60,
            has_thinking: false,
            tool_names: ["read_file", "edit_file", "task"],
            tool_call_ids: ["tc-read", "tc-edit", "tc-task"],
          },
          {
            step_index: 3,
            duration_ms: 170,
            input_tokens: 320,
            output_tokens: 40,
            has_thinking: true,
            thinking: "Step 3: run pytest suite",
            tool_names: ["execute"],
            tool_call_ids: ["tc-verify"],
          },
        ],
      },
      created_at: "2026-11-28T05:00:02Z",
    },
  ];

  const session: Session = {
    id: "s-1",
    title: "Upgrade service version",
    workspace_path: "/work/repo",
    mode: "auto",
    status: "idle",
    pending_interrupt: null,
    created_at: "2026-11-28T05:00:00Z",
    updated_at: "2026-11-28T05:00:02Z",
  };
  const wsInfo: WorkspaceInfo = {
    path: "/work/repo",
    name: "repo",
    is_git_repo: true,
    branch: "main",
  };

  it("clusters module activity, nests subagent calls, and classifies guardrail blocks", () => {
    const summary = deriveSessionTrace(sampleMessages, null, "/work/repo", {});

    expect(summary.totals.turnCount).toBe(1);
    expect(summary.totals.modelSteps).toBe(3);
    expect(summary.totals.inputTokens).toBe(940);
    expect(summary.totals.outputTokens).toBe(150);
    expect(summary.totals.filesRead).toBe(2);
    expect(summary.totals.filesEdited).toBe(1);
    expect(summary.totals.guardrailBlocks).toBe(1);
    expect(summary.totals.subagentRuns).toBe(1);

    const agentMod = summary.modules.find((m) => m.module === "backend/app/domains/agent");
    expect(agentMod).toBeDefined();
    expect(agentMod?.reads).toBe(1);
    expect(agentMod?.edits).toBe(1);

    const testsMod = summary.modules.find((m) => m.module === "tests/unit");
    expect(testsMod).toBeDefined();
    expect(testsMod?.reads).toBe(1);

    expect(summary.turns).toHaveLength(1);
    expect(summary.turns[0].guardrails[0].kind).toBe("LanguageGuard");
    const taskNode = summary.turns[0].rootTools.find((t) => t.record.id === "tc-task");
    expect(taskNode?.children).toHaveLength(1);
    expect(taskNode?.children[0].name).toBe("read_file");
  });

  it("builds a chronological execution DAG with monotonic X ordering, multi-turn swimlanes, diff previews, and secret redaction", () => {
    const multiTurnMessages: ChatMessage[] = [
      ...sampleMessages,
      {
        id: "u-2",
        session_id: "s-1",
        role: "user",
        content: "변경 사항 다시 확인해줘",
        thinking: "",
        tool_calls: [],
        created_at: "2026-11-28T05:01:00Z",
      },
      {
        id: "a-2",
        session_id: "s-1",
        role: "assistant",
        content: "모든 변경 사항이 정상입니다.",
        thinking: "Quick check.",
        tool_calls: [],
        created_at: "2026-11-28T05:01:01Z",
      },
    ];
    const summary = deriveSessionTrace(multiTurnMessages, null, "/work/repo", {});
    const board = buildAgentTrailBoard(summary, session, wsInfo, "auto", "all");

    expect(board.components.map((c) => c.title)).toEqual(
      expect.arrayContaining([
        "Turn 1 · 요청",
        "Step 1 · 코드 탐색 (grep)",
        "Step 2 · 서브에이전트 (reviewer)",
        "서브에이전트 · reviewer",
        "Step 3 · 검증 테스트 실행",
        "검증 통과 · 답변 완료",
        "Turn 2 · 요청",
        "답변 완료",
      ]),
    );

    expect(board.hud.stepLabel).toBe("2턴 · 4스텝");
    expect(board.hud.tokenLabel).toBe("940 in / 150 out tok");

    const editTask = board.tasks.find(
      (t) =>
        t.id === "turn-1-step-2-tool-tc-edit" &&
        t.filePath === "backend/app/domains/agent/service.py",
    );
    expect(editTask?.editable).toBe(true);
    expect(editTask?.inspect?.kind).toBe("tool");
    if (editTask?.inspect?.kind === "tool") {
      expect(editTask.inspect.diffPreview).toContain("-v1");
      expect(editTask.inspect.diffPreview).toContain("+v2");
      expect(editTask.inspect.inputItems?.some((i) => i.label === "수정 파일")).toBe(true);
    }
    expect(buildEditToolDiffPreview("service.py", "alpha", "beta")).toContain(
      "@@ -1,1 +1,1 @@\n-alpha\n+beta",
    );

    // Secrets in args/outputs MUST never leak into board tasks or HUD
    const serialized = JSON.stringify(board);
    expect(serialized).not.toContain("sk-live-secret-123456789");

    const layout = boardLayout(board, {
      openNodes: new Set(),
      closedNodes: new Set(),
      unfoldAll: false,
    });
    expect(layout.pos["turn-1-step-1"].nodeX).toBeGreaterThan(layout.pos["turn-1-prompt"].nodeX);
    expect(layout.pos["turn-1-step-2"].nodeX).toBeGreaterThan(layout.pos["turn-1-step-1"].nodeX);
    expect(layout.pos["turn-1-step-2-sub-0"].nodeX).toBeGreaterThan(
      layout.pos["turn-1-step-2"].nodeX,
    );
    expect(layout.pos["turn-1-step-3"].nodeX).toBeGreaterThan(
      layout.pos["turn-1-step-2-sub-0"].nodeX,
    );
    expect(layout.pos["turn-1-done"].nodeX).toBeGreaterThan(layout.pos["turn-1-step-3"].nodeX);
    // Turn 2 swimlane sits strictly below Turn 1 swimlane
    expect(layout.pos["turn-2-prompt"].nodeY).toBeGreaterThan(layout.pos["turn-1-prompt"].nodeY);

    const edges = boardEdges(board, layout);
    expect(edges.some((e) => e.kind === "blocked")).toBe(true);
    expect(edges.some((e) => e.kind === "done")).toBe(true);
    expect(edges.some((e) => e.kind === "link")).toBe(true);
  });

  it("surfaces live frontier visibility during pre-tool thinking, tool execution, and HITL interrupts", () => {
    const nowMs = 1_700_000_005_000;
    // 1. Pre-tool <think> inference (0 tool calls so far)
    const thinkingSummary = deriveSessionTrace(
      [
        {
          id: "u-live",
          session_id: "s-1",
          role: "user",
          content: "Fix auth bug",
          thinking: "",
          tool_calls: [],
          created_at: "2026-11-28T05:00:00Z",
        },
      ],
      {
        thinking: "Analyzing auth middleware flow before reading files",
        content: "",
        startedAtMs: nowMs - 3200,
        steps: [],
        tool_calls: [],
      },
      "/work/repo",
      {},
      nowMs,
    );
    const thinkingBoard = buildAgentTrailBoard(thinkingSummary, session, wsInfo, "auto", "all", {
      nowMs,
    });
    expect(thinkingBoard.hud.isLive).toBe(true);
    expect(thinkingBoard.activeNodeId).toBe("turn-1-frontier");
    const frontier = thinkingBoard.components.find((c) => c.id === "turn-1-frontier");
    expect(frontier?.status).toBe("active");
    expect(frontier?.title).toBe("모델 추론 및 계획 수립 중");
    expect(frontier?.activeWord).toContain("3.2s");
    if (frontier?.inspect?.kind === "reasoning") {
      expect(frontier.inspect.thinking).toContain("Analyzing auth middleware flow");
    }

    // 2. Active tool execution
    const toolSummary = deriveSessionTrace(
      [
        {
          id: "u-live",
          session_id: "s-1",
          role: "user",
          content: "Fix auth bug",
          thinking: "",
          tool_calls: [],
          created_at: "2026-11-28T05:00:00Z",
        },
      ],
      {
        thinking: "Checking files",
        content: "",
        startedAtMs: nowMs - 2000,
        steps: [
          {
            step_index: 1,
            duration_ms: 400,
            input_tokens: 200,
            output_tokens: 40,
            has_thinking: true,
            tool_names: ["read_file"],
            tool_call_ids: ["tc-read-live"],
          },
        ],
        tool_calls: [
          {
            id: "tc-read-live",
            name: "read_file",
            args: { file_path: "/backend/app/domains/agent/harness.py" },
            output: "",
            status: "running",
          },
        ],
      },
      "/work/repo",
      {},
      nowMs,
    );
    const toolBoard = buildAgentTrailBoard(toolSummary, session, wsInfo, "auto", "all", { nowMs });
    expect(toolBoard.activeNodeId).toBe("turn-1-step-1");
    expect(toolBoard.hud.headline).toContain("read_file 실행 중");
    expect(toolBoard.hud.activeToolName).toBe("read_file");

    // 3. Pending HITL interrupt node
    const pausedSession: Session = {
      ...session,
      status: "awaiting_approval",
      pending_interrupt: {
        kind: "shell_approval",
        summary: "Destructive command requires confirmation",
        command: "rm -rf build/",
      },
    };
    const intBoard = buildAgentTrailBoard(summaryForSinglePrompt(), pausedSession, wsInfo, "auto", "all");
    expect(intBoard.hud.isAwaitingApproval).toBe(true);
    expect(intBoard.activeNodeId).toBe("turn-1-interrupt");
    expect(intBoard.components.find((c) => c.id === "turn-1-interrupt")?.title).toBe(
      "셸 명령 실행 승인 대기",
    );
  });

  it("collects untruncated guardrail/stream/tool issues and appends terminal error node on streamError", () => {
    const summary = deriveSessionTrace(sampleMessages, null, "/work/repo", {});
    const issues = collectTrailIssues(
      summary,
      "OpenAIError: Bearer sk-live-secret-123456789 upstream 502",
      "auto",
      "/work/repo",
    );
    expect(issues.length).toBeGreaterThanOrEqual(2);
    expect(issues[0].kind).toBe("stream_error");
    if (issues[0].kind === "stream_error") {
      expect(issues[0].errorMessage).toContain("upstream 502");
      expect(issues[0].errorMessage).not.toContain("sk-live-secret-123456789");
    }
    const guardIssue = issues.find((i) => i.kind === "guardrail");
    expect(guardIssue).toBeDefined();
    if (guardIssue?.kind === "guardrail") {
      expect(guardIssue.fullOutput).toContain("配置文件");
      expect(guardIssue.argsJson).toContain("pattern");
    }

    const board = buildAgentTrailBoard(summary, session, wsInfo, "auto", "all", {
      streamError: "upstream 502",
    });
    const errNode = board.components.find((c) => c.id === "turn-1-error");
    expect(errNode?.status).toBe("blocked");
    expect(errNode?.activeWord).toBe("오류");
    expect(board.tasks.some((t) => t.id === "turn-1-error-detail" && t.status === "blocked")).toBe(
      true,
    );
    expect(summary.turns[0].thinking).toBe("Inspecting service and delegating review.");
  });
});

function summaryForSinglePrompt() {
  return deriveSessionTrace(
    [
      {
        id: "u-int",
        session_id: "s-1",
        role: "user",
        content: "Clean build folder",
        thinking: "",
        tool_calls: [],
        created_at: "2026-11-28T05:00:00Z",
      },
      {
        id: "a-int",
        session_id: "s-1",
        role: "assistant",
        content: "",
        thinking: "Need approval for rm.",
        tool_calls: [],
        created_at: "2026-11-28T05:00:01Z",
      },
    ],
    null,
    "/work/repo",
    {},
  );
}
