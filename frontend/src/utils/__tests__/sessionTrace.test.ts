import { describe, expect, it } from "vitest";
import type { ChatMessage, Session, WorkspaceInfo } from "../../api/types";
import { boardEdges, boardLayout } from "../agenttrailGraph";
import { buildAgentTrailBoard, collectTrailIssues, deriveSessionTrace } from "../sessionTrace";

describe("sessionTrace pure selectors and AgentTrail graph builder", () => {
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
          args: { subagent_type: "reviewer", description: "Review service.py diff sk-live-secret-123456789" },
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
            tool_names: ["grep"],
          },
          {
            step_index: 2,
            duration_ms: 240,
            input_tokens: 320,
            output_tokens: 60,
            has_thinking: false,
            tool_names: ["read_file", "edit_file", "task"],
          },
          {
            step_index: 3,
            duration_ms: 170,
            input_tokens: 320,
            output_tokens: 40,
            has_thinking: true,
            tool_names: ["execute"],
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

  it("builds a 5-column AgentTrail pipeline board with coordinates, edges, editable file links, and secret redaction", () => {
    const summary = deriveSessionTrace(sampleMessages, null, "/work/repo", {});
    const board = buildAgentTrailBoard(summary, session, wsInfo, "auto", "all");

    const cols = new Set(board.components.map((c) => c.col));
    expect([...cols].sort()).toEqual([0, 1, 2, 3, 4]);

    expect(board.components.map((c) => c.title)).toEqual(
      expect.arrayContaining([
        "Prompt & Context Gate",
        "Explore Codebase",
        "Model Reasoning & Plan",
        "Subagent: reviewer",
        "Middleware & ShellGuard",
        "backend/app/domains/agent",
        "Verification & Synthesis",
      ]),
    );

    expect(board.hud.stepLabel).toBe("1 turn · 3 steps");
    expect(board.hud.tokenLabel).toBe("940 in / 150 out tok");

    const editedFileTask = board.tasks.find(
      (t) => t.filePath === "backend/app/domains/agent/service.py",
    );
    expect(editedFileTask?.editable).toBe(true);

    // Secrets in args/outputs MUST never leak into board tasks or HUD
    const serialized = JSON.stringify(board);
    expect(serialized).not.toContain("sk-live-secret-123456789");

    const layout = boardLayout(board, {
      openNodes: new Set(),
      closedNodes: new Set(),
      unfoldAll: false,
    });
    expect(layout.width).toBeGreaterThan(640);
    expect(layout.height).toBeGreaterThan(340);
    // Col 1 sits strictly to the right of Col 0
    expect(layout.pos["stage-explore"].nodeX).toBeGreaterThan(layout.pos["stage-ingress"].nodeX);
    expect(layout.pos["stage-verify"].nodeX).toBeGreaterThan(layout.pos["stage-guard"].nodeX);

    const edges = boardEdges(board, layout);
    expect(edges.some((e) => e.kind === "blocked")).toBe(true);
    expect(edges.some((e) => e.kind === "done")).toBe(true);
    expect(edges.some((e) => e.kind === "link")).toBe(true);
  });

  it("marks active live pipeline stages (Exploring, Thinking, Self-Correcting, Editing, Verifying) while streaming", () => {
    const liveSummary = deriveSessionTrace(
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
        startedAtMs: Date.now() - 2000,
        steps: [
          {
            step_index: 1,
            duration_ms: 400,
            input_tokens: 200,
            output_tokens: 40,
            has_thinking: true,
            tool_names: ["read_file", "execute"],
          },
        ],
        tool_calls: [
          {
            id: "tc-err",
            name: "execute",
            args: { command: "rm -rf /tmp/x" },
            output: "Command blocked: dangerous command",
            status: "error",
          },
          {
            id: "tc-read-live",
            name: "read_file",
            args: { file_path: "/backend/app/domains/agent/harness.py" },
            output: "",
            status: "running",
          },
          {
            id: "tc-edit-live",
            name: "edit_file",
            args: { file_path: "/backend/app/domains/agent/harness.py" },
            output: "",
            status: "running",
          },
          {
            id: "tc-pytest-live",
            name: "execute",
            args: { command: "pytest -q" },
            output: "",
            status: "running",
          },
        ],
      },
      "/work/repo",
    );

    const board = buildAgentTrailBoard(liveSummary, session, wsInfo, "auto", "all");
    const byId = Object.fromEntries(board.components.map((c) => [c.id, c]));

    expect(board.hud.isLive).toBe(true);
    expect(byId["stage-explore"].status).toBe("active");
    expect(byId["stage-explore"].activeWord).toBe("Exploring");
    expect(byId["stage-guard"].status).toBe("active");
    expect(byId["stage-guard"].activeWord).toBe("Self-Correcting");
    expect(byId["stage-verify"].status).toBe("active");
    expect(byId["stage-verify"].activeWord).toBe("Verifying");
  });

  it("collects untruncated guardrail/stream/tool issues and marks blocked stage on streamError", () => {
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
    const byId = Object.fromEntries(board.components.map((c) => [c.id, c]));
    expect(byId["stage-reason"].status).toBe("blocked");
    expect(byId["stage-reason"].activeWord).toBe("Error");
    expect(board.tasks.some((t) => t.id === "reason-stream-error" && t.status === "blocked")).toBe(
      true,
    );
    expect(summary.turns[0].thinking).toBe("Inspecting service and delegating review.");
  });
});
