import { describe, expect, it } from "vitest";
import type { ChatMessage, PendingInterrupt } from "@/features/sessions";
import {
  buildEditToolDiffPreview,
  buildWaterfallTurns,
  collectTrailIssues,
  deriveSessionTrace,
  deriveRunTelemetry,
} from "../trace";

describe("sessionTrace pure selectors, flat waterfall, and run telemetry builders", () => {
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

  it("builds multi-turn waterfall spans, nested subagent spans, bottlenecks, filters, and redacts secrets", () => {
    const multiTurnMessages: ChatMessage[] = [
      ...sampleMessages,
      {
        id: "u-2",
        session_id: "s-1",
        role: "user",
        content: "Re-check all changed files",
        thinking: "",
        tool_calls: [],
        created_at: "2026-11-28T05:01:00Z",
      },
      {
        id: "a-2",
        session_id: "s-1",
        role: "assistant",
        content: "All changes verified.",
        thinking: "Quick check.",
        tool_calls: [],
        created_at: "2026-11-28T05:01:01Z",
      },
    ];
    const summary = deriveSessionTrace(multiTurnMessages, null, "/work/repo", {
      "a-1": 1000,
    });
    const turns = buildWaterfallTurns(summary, "all", "all", "/work/repo");
    expect(turns).toHaveLength(2);
    expect(turns[0].spans.some((sp) => sp.label === "Step 1 · Read (grep)")).toBe(true);
    expect(turns[0].spans.some((sp) => sp.label === "Step 2 · Subagent (reviewer)")).toBe(true);
    expect(turns[0].spans.some((sp) => sp.label === "Step 3 · Run checks")).toBe(true);
    expect(turns[1].verificationStamp).toBeNull();

    const latestOnly = buildWaterfallTurns(summary, "latest", "all", "/work/repo");
    expect(latestOnly).toHaveLength(1);
    expect(latestOnly[0].turnIndex).toBe(2);

    const editSpan = turns[0].spans.find(
      (sp) =>
        sp.kind === "tool" &&
        sp.label === "edit_file" &&
        sp.filePath === "backend/app/domains/agent/service.py",
    );
    expect(editSpan?.editable).toBe(true);
    expect(editSpan?.inspect.kind).toBe("tool");
    if (editSpan?.inspect.kind === "tool") {
      expect(editSpan.inspect.diffPreview).toContain("-v1");
      expect(editSpan.inspect.diffPreview).toContain("+v2");
      expect(editSpan.inspect.inputItems?.some((i) => i.label === "File")).toBe(true);
    }
    expect(buildEditToolDiffPreview("service.py", "alpha", "beta")).toContain(
      "@@ -1,1 +1,1 @@\n-alpha\n+beta",
    );

    const subSpan = turns[0].spans.find((sp) => sp.kind === "subagent");
    expect(subSpan?.label).toBe("subagent · reviewer");
    expect(subSpan?.children?.map((c) => c.label)).toEqual(["read_file"]);

    // Longest reasoning step in a >=300ms turn (>=35% share) is flagged as bottleneck.
    expect(turns[0].spans.some((sp) => sp.isBottleneck && sp.sharePct >= 35)).toBe(true);

    // Filter variants: tools, subagents, errors
    const toolOnly = buildWaterfallTurns(summary, "all", "tools", "/work/repo")[0];
    expect(toolOnly.spans.every((sp) => sp.kind === "tool" || sp.kind === "subagent")).toBe(true);
    const subOnly = buildWaterfallTurns(summary, "all", "subagents", "/work/repo")[0];
    expect(subOnly.spans.every((sp) => sp.kind === "subagent")).toBe(true);
    const errOnly = buildWaterfallTurns(summary, "all", "errors", "/work/repo")[0];
    expect(errOnly.spans.some((sp) => sp.kind === "guardrail")).toBe(true);

    // Secrets in args/outputs MUST never leak into waterfall spans or telemetry
    expect(JSON.stringify(turns)).not.toContain("sk-live-secret-123456789");
  });

  it("derives run telemetry during pre-tool thinking, live tool execution, and HITL interrupts", () => {
    const nowMs = 1_700_000_005_000;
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
    const thinkingTurns = buildWaterfallTurns(
      thinkingSummary,
      "all",
      "all",
      "/work/repo",
    );
    const thinkingTel = deriveRunTelemetry(thinkingSummary, thinkingTurns, 0, null, 128_000);
    expect(thinkingTel.statusLabel).toBe("Running");
    expect(thinkingTel.statusVariant).toBe("accent");
    expect(thinkingTel.headline).toBe("Reasoning");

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
    const toolTurns = buildWaterfallTurns(toolSummary, "all", "all", "/work/repo");
    const toolTel = deriveRunTelemetry(toolSummary, toolTurns, 0, null, 128_000);
    expect(toolTel.headline).toContain("read_file");

    const interrupt: PendingInterrupt = {
      kind: "shell_approval",
      summary: "Destructive command requires confirmation",
      command: "rm -rf build/",
    };
    const intSummary = summaryForSinglePrompt();
    const intTurns = buildWaterfallTurns(
      intSummary,
      "all",
      "all",
      "/work/repo",
      interrupt,
    );
    const intTel = deriveRunTelemetry(intSummary, intTurns, 0, interrupt, 128_000);
    expect(intTel.statusLabel).toBe("Approval needed");
    expect(intTel.statusVariant).toBe("warning");
    expect(intTel.headline).toBe("Shell command approval required");
    expect(intTurns[0].spans.some((sp) => sp.kind === "interrupt")).toBe(true);
  });

  it("collects untruncated guardrail/stream issues, strips secrets, and updates issue telemetry", () => {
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

    const turns = buildWaterfallTurns(summary, "all", "all", "/work/repo");
    const telemetry = deriveRunTelemetry(summary, turns, issues.length, null, 128_000);
    expect(telemetry.issueCount).toBe(issues.length);
    expect(telemetry.statusVariant).toBe("error");
    expect(telemetry.contextPct).toBe(0);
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
