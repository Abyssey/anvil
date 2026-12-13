import { describe, expect, it } from "vitest";
import type { ChatMessage, ToolCallRecord } from "../types";
import {
  computeAssistantTurnDurationMs,
  formatExplorationLiveStatus,
  formatExplorationSummary,
  formatWorkedDuration,
  formatWorkingDuration,
  groupToolCalls,
  isGroupedActivityTool,
  isReadExplorationTool,
} from "../toolCallGrouping";

function makeTool(
  id: string,
  name: string,
  args: Record<string, unknown> = {},
  status = "success",
  output = "",
): ToolCallRecord {
  return { id, name, args, status, output, subagent: null };
}

function makeMessage(
  id: string,
  role: "user" | "assistant",
  createdAt: string,
): ChatMessage {
  return {
    id,
    session_id: "sess-1",
    role,
    content: role === "user" ? "Question" : "Answer",
    thinking: "",
    tool_calls: [],
    created_at: createdAt,
  };
}

describe("isReadExplorationTool", () => {
  it("classifies read-only exploration tools as true", () => {
    for (const tool of [
      "ls",
      "glob",
      "grep",
      "read_file",
      "list_files",
      "find_files",
      "search",
      "search_files",
      "view_file",
      " READ_FILE ",
    ]) {
      expect(isReadExplorationTool(tool)).toBe(true);
    }
  });

  it("classifies mutating, shell, and delegation tools as false for pure read-only helper", () => {
    for (const tool of [
      "edit_file",
      "write_file",
      "delete",
      "execute",
      "bash",
      "task",
      "write_todos",
      "custom_tool",
    ]) {
      expect(isReadExplorationTool(tool)).toBe(false);
    }
  });

  it("includes execute, file edits, and write_todos in isGroupedActivityTool while excluding task and ask_user", () => {
    for (const tool of ["ls", "read_file", "grep", "edit_file", "write_file", "delete", "execute", "bash", "write_todos"]) {
      expect(isGroupedActivityTool(tool)).toBe(true);
    }
    for (const tool of ["task", "ask_user", "custom_tool"]) {
      expect(isGroupedActivityTool(tool)).toBe(false);
    }
  });
});

describe("groupToolCalls", () => {
  it("returns an empty array when there are no tool calls", () => {
    expect(
      groupToolCalls([], {
        isStreaming: false,
        hasAssistantTextStarted: false,
        groupKeyPrefix: "m1",
      }),
    ).toEqual([]);
  });

  it("merges consecutive read exploration calls without mutating raw input", () => {
    const raw: ToolCallRecord[] = [
      makeTool("tc-1", "ls", { path: "/backend" }),
      makeTool("tc-2", "read_file", { file_path: "/backend/app.py" }),
      makeTool("tc-3", "grep", { pattern: "DeepAgentHarness", path: "/backend" }),
    ];
    const snapshot = structuredClone(raw);

    const blocks = groupToolCalls(raw, {
      isStreaming: false,
      hasAssistantTextStarted: false,
      groupKeyPrefix: "m1",
    });

    expect(raw).toEqual(snapshot);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].kind).toBe("exploration_group");
    if (blocks[0].kind === "exploration_group") {
      expect(blocks[0].calls).toHaveLength(3);
      expect(blocks[0].status).toBe("completed");
      expect(blocks[0].summaryLabel).toBe("Listed 1 dir · Read 1 file · 1 search");
      expect(blocks[0].errorCount).toBe(0);
    }
  });

  it("unifies exploration, edit_file, write_file, execute, and write_todos into one group and splits only on non-grouped tools", () => {
    const raw: ToolCallRecord[] = [
      makeTool("tc-1", "ls", { path: "/" }),
      makeTool("tc-2", "read_file", { file_path: "/a.py" }),
      makeTool("tc-3", "edit_file", { file_path: "/a.py" }),
      makeTool("tc-4", "read_file", { file_path: "/b.py" }),
      makeTool("tc-5", "glob", { pattern: "**/*.ts" }),
      makeTool("tc-6", "write_file", { file_path: "/c.py" }),
      makeTool("tc-7", "execute", { command: "pytest -q" }, "error", "1 failed"),
      makeTool("tc-8", "write_todos", { todos: [{ content: "Fix test", status: "in_progress" }] }),
      makeTool("tc-9", "ask_user", { questions: [] }),
      makeTool("tc-10", "view_file", { path: "/README.md" }),
    ];

    const blocks = groupToolCalls(raw, {
      isStreaming: false,
      hasAssistantTextStarted: false,
      groupKeyPrefix: "m2",
    });

    expect(blocks.map((b) => b.kind)).toEqual([
      "exploration_group",
      "single_tool",
      "exploration_group",
    ]);
    if (blocks[0].kind === "exploration_group") {
      expect(blocks[0].calls.map((c) => c.id)).toEqual([
        "tc-1", "tc-2", "tc-3", "tc-4", "tc-5", "tc-6", "tc-7", "tc-8",
      ]);
      expect(blocks[0].summaryLabel).toBe(
        "Listed 1 dir · Read 2 files · 1 search · Edited 2 files · Ran 1 cmd · Updated todos 1x",
      );
      expect(blocks[0].errorCount).toBe(1);
    }
    if (blocks[1].kind === "single_tool") {
      expect(blocks[1].call.name).toBe("ask_user");
    }
    if (blocks[2].kind === "exploration_group") {
      expect(blocks[2].calls.map((c) => c.id)).toEqual(["tc-10"]);
    }
  });

  it("splits consecutive read calls when interleaved assistant text boundary is present", () => {
    const raw: ToolCallRecord[] = [
      makeTool("tc-1", "ls", { path: "/backend" }),
      makeTool("tc-2", "read_file", { file_path: "/backend/main.py" }),
      makeTool("tc-3", "read_file", { file_path: "/frontend/App.tsx" }, "running"),
    ];

    const blocks = groupToolCalls(raw, {
      isStreaming: true,
      hasAssistantTextStarted: false,
      textSplitIndices: [2],
      groupKeyPrefix: "stream",
    });

    expect(blocks).toHaveLength(2);
    expect(blocks[0].kind).toBe("exploration_group");
    expect(blocks[1].kind).toBe("exploration_group");
    if (blocks[0].kind === "exploration_group" && blocks[1].kind === "exploration_group") {
      expect(blocks[0].calls.map((c) => c.id)).toEqual(["tc-1", "tc-2"]);
      expect(blocks[0].status).toBe("completed");
      expect(blocks[1].calls.map((c) => c.id)).toEqual(["tc-3"]);
      expect(blocks[1].status).toBe("running");
      expect(blocks[1].activeLabel).toBe("Reading App.tsx...");
    }
  });

  it("marks trailing exploration group running ONLY when streaming, no assistant text started, and an active call exists", () => {
    const runningCalls: ToolCallRecord[] = [
      makeTool("tc-1", "ls", { path: "/backend" }, "success"),
      makeTool("tc-2", "read_file", { file_path: "/backend/app.py" }, "running"),
    ];

    const active = groupToolCalls(runningCalls, {
      isStreaming: true,
      hasAssistantTextStarted: false,
      groupKeyPrefix: "stream",
    });
    expect(active[0].kind === "exploration_group" && active[0].status).toBe("running");

    const textStarted = groupToolCalls(runningCalls, {
      isStreaming: true,
      hasAssistantTextStarted: true,
      groupKeyPrefix: "stream",
    });
    expect(textStarted[0].kind === "exploration_group" && textStarted[0].status).toBe("completed");

    const notStreaming = groupToolCalls(runningCalls, {
      isStreaming: false,
      hasAssistantTextStarted: false,
      groupKeyPrefix: "m1",
    });
    expect(notStreaming[0].kind === "exploration_group" && notStreaming[0].status).toBe("completed");

    const allFinished = groupToolCalls(
      [
        makeTool("tc-1", "ls", { path: "/backend" }, "success"),
        makeTool("tc-2", "read_file", { file_path: "/backend/app.py" }, "success"),
      ],
      {
        isStreaming: true,
        hasAssistantTextStarted: false,
        groupKeyPrefix: "stream",
      },
    );
    expect(allFinished[0].kind === "exploration_group" && allFinished[0].status).toBe("completed");

    const nonTrailingGroup = groupToolCalls(
      [
        makeTool("tc-1", "read_file", { file_path: "/backend/app.py" }, "running"),
        makeTool("tc-2", "ask_user", { questions: [] }, "running"),
      ],
      {
        isStreaming: true,
        hasAssistantTextStarted: false,
        groupKeyPrefix: "stream",
      },
    );
    expect(
      nonTrailingGroup[0].kind === "exploration_group" && nonTrailingGroup[0].status,
    ).toBe("completed");
  });

  it("keeps group IDs stable as additional calls stream in", () => {
    const step1 = groupToolCalls([makeTool("tc-1", "ls", { path: "/" }, "running")], {
      isStreaming: true,
      hasAssistantTextStarted: false,
      groupKeyPrefix: "sess-1:stream",
    });
    const step2 = groupToolCalls(
      [
        makeTool("tc-1", "ls", { path: "/" }, "success"),
        makeTool("tc-2", "read_file", { file_path: "/README.md" }, "running"),
      ],
      {
        isStreaming: true,
        hasAssistantTextStarted: false,
        groupKeyPrefix: "sess-1:stream",
      },
    );
    const step3 = groupToolCalls(
      [
        makeTool("tc-1", "ls", { path: "/" }, "success"),
        makeTool("tc-2", "read_file", { file_path: "/README.md" }, "success"),
        makeTool("tc-3", "edit_file", { file_path: "/README.md" }, "success"),
        makeTool("tc-4", "execute", { command: "pytest -q" }, "running"),
      ],
      {
        isStreaming: true,
        hasAssistantTextStarted: false,
        groupKeyPrefix: "sess-1:stream",
      },
    );

    expect(step1[0].id).toBe(step2[0].id);
    expect(step2[0].id).toBe(step3[0].id);
    expect(step3).toHaveLength(1);
  });
});

describe("formatExplorationLiveStatus & formatExplorationSummary", () => {
  it("formats concise live labels for read, search, directory, edit, execute, and todo calls", () => {
    expect(
      formatExplorationLiveStatus([
        makeTool("tc-1", "ls", { path: "/backend" }, "success"),
        makeTool("tc-2", "read_file", { file_path: "/backend/app/app.py" }, "running"),
      ]),
    ).toBe("Reading app.py...");

    expect(
      formatExplorationLiveStatus([
        makeTool("tc-1", "grep", { pattern: "DeepAgentHarness", path: "/backend" }, "running"),
      ]),
    ).toBe('Searching "DeepAgentHarness"...');

    expect(
      formatExplorationLiveStatus([makeTool("tc-1", "ls", { path: "/backend" }, "running")]),
    ).toBe("Listing /backend...");

    expect(formatExplorationLiveStatus([makeTool("tc-1", "read_file", {}, "running")])).toBe(
      "Reading file...",
    );

    expect(
      formatExplorationLiveStatus([makeTool("tc-1", "edit_file", { file_path: "/backend/app.py" }, "running")]),
    ).toBe("Editing app.py...");

    expect(
      formatExplorationLiveStatus([makeTool("tc-1", "execute", { command: "pytest -q\necho ok" }, "running")]),
    ).toBe("Running pytest -q...");

    expect(
      formatExplorationLiveStatus([makeTool("tc-1", "write_todos", { todos: [] }, "running")]),
    ).toBe("Updating tasks...");
  });

  it("formats concise non-zero summaries", () => {
    expect(
      formatExplorationSummary([
        makeTool("1", "read_file", { file_path: "/a.py" }),
        makeTool("2", "read_file", { file_path: "/b.py" }),
        makeTool("3", "read_file", { file_path: "/c.py" }),
        makeTool("4", "view_file", { file_path: "/d.py" }),
        makeTool("5", "grep", { pattern: "foo" }),
        makeTool("6", "glob", { pattern: "*.py" }),
      ]),
    ).toBe("Read 4 files · 2 searches");

    expect(
      formatExplorationSummary([
        makeTool("1", "ls", { path: "/backend" }),
        makeTool("2", "read_file", { file_path: "/a.py" }),
        makeTool("3", "read_file", { file_path: "/b.py" }),
        makeTool("4", "read_file", { file_path: "/c.py" }),
      ]),
    ).toBe("Listed 1 dir · Read 3 files");
  });
});

describe("formatWorkedDuration & computeAssistantTurnDurationMs", () => {
  it("formats worked and live working durations concisely", () => {
    expect(formatWorkedDuration(0)).toBe("Worked for <1s");
    expect(formatWorkedDuration(850)).toBe("Worked for <1s");
    expect(formatWorkedDuration(-500)).toBe("Worked for <1s");
    expect(formatWorkedDuration(Number.NaN)).toBe("Worked for <1s");
    expect(formatWorkedDuration(8000)).toBe("Worked for 8s");
    expect(formatWorkedDuration(60_000)).toBe("Worked for 1m");
    expect(formatWorkedDuration(74_000)).toBe("Worked for 1m 14s");
    expect(formatWorkedDuration(3_600_000)).toBe("Worked for 1h");
    expect(formatWorkedDuration(3_665_000)).toBe("Worked for 1h 1m 5s");

    expect(formatWorkingDuration(400)).toBe("Working · <1s");
    expect(formatWorkingDuration(3_200)).toBe("Working · 3s");
    expect(formatWorkingDuration(74_000)).toBe("Working · 1m 14s");
  });

  it("prefers recorded duration and falls back to valid preceding user timestamp delta", () => {
    const messages: ChatMessage[] = [
      makeMessage("u1", "user", "2026-11-22T00:00:00.000Z"),
      makeMessage("a1", "assistant", "2026-11-22T00:00:08.500Z"),
      makeMessage("a2", "assistant", "2026-11-22T00:00:15.000Z"),
      makeMessage("u2", "user", "2026-11-22T00:01:00.000Z"),
      makeMessage("a3", "assistant", "2026-11-22T00:00:50.000Z"), // negative delta
      makeMessage("u3", "user", "2026-11-22T00:00:00.000Z"),
      makeMessage("a4", "assistant", "2026-11-23T00:00:00.000Z"), // exactly 24h -> invalid
      makeMessage("u4", "user", "not-a-date"),
      makeMessage("a5", "assistant", "2026-11-22T00:00:05.000Z"),
    ];

    expect(computeAssistantTurnDurationMs(messages, 0)).toBeNull();
    expect(computeAssistantTurnDurationMs(messages, 1)).toBe(8500);
    expect(computeAssistantTurnDurationMs(messages, 1, { a1: 4200 })).toBe(4200);
    expect(computeAssistantTurnDurationMs(messages, 2)).toBeNull();
    expect(computeAssistantTurnDurationMs(messages, 2, { a2: 6100 })).toBe(6100);
    expect(computeAssistantTurnDurationMs(messages, 4)).toBeNull();
    expect(computeAssistantTurnDurationMs(messages, 6)).toBeNull();
    expect(computeAssistantTurnDurationMs(messages, 8)).toBeNull();
  });
});

describe("subagent grouping & review telemetry", () => {
  it("nests child tool calls inside their parent task subagent block and parses reviewer findings", () => {
    const records: ToolCallRecord[] = [
      makeTool("tc-edit", "edit_file", { file_path: "/backend/app.py" }),
      makeTool("tc-test", "execute", { command: "pytest -q" }),
      {
        id: "task-rev",
        name: "task",
        args: {
          subagent_type: "reviewer",
          description: "Audit backend/app.py for regressions and DDD compliance",
        },
        status: "success",
        output: "[Nit] `backend/app.py`: docstring 보강 권장\n[Pre-existing] 기존 헬퍼 유지",
        subagent: null,
        duration_ms: 2400,
      },
      {
        id: "child-1",
        name: "read_file",
        args: { file_path: "/backend/app.py" },
        status: "success",
        output: "code",
        subagent: "reviewer",
        parent_id: "task-rev",
      },
      {
        id: "child-2",
        name: "grep",
        args: { pattern: "journal_mode", path: "/backend" },
        status: "success",
        output: "match",
        subagent: "reviewer",
        parent_id: "task-rev",
      },
    ];

    const blocks = groupToolCalls(records, {
      isStreaming: false,
      hasAssistantTextStarted: true,
      groupKeyPrefix: "m-rev",
    });

    // Child read_file/grep calls MUST NOT leak into a top-level exploration_group!
    expect(blocks.map((b) => b.kind)).toEqual(["exploration_group", "subagent_group"]);
    const subBlock = blocks[1];
    expect(subBlock.kind).toBe("subagent_group");
    if (subBlock.kind === "subagent_group") {
      expect(subBlock.isParallel).toBe(false);
      expect(subBlock.items).toHaveLength(1);
      const item = subBlock.items[0];
      expect(item.role).toBe("reviewer");
      expect(item.roleLabel).toBe("Code Reviewer");
      expect(item.nestedCalls.map((c) => c.id)).toEqual(["child-1", "child-2"]);
      expect(item.summaryLabel).toBe("Completed · 2 tool calls (Read 1 file · 1 search) · 2s");
      expect(item.findingCounts).toEqual({ important: 0, nit: 1, preExisting: 1 });
    }
  });

  it("groups parallel explorer and reviewer task calls with live running telemetry", () => {
    const records: ToolCallRecord[] = [
      {
        id: "task-exp",
        name: "task",
        args: { subagent_type: "explorer", description: "Map frontend components" },
        status: "running",
        output: "",
        subagent: null,
      },
      {
        id: "task-rev",
        name: "task",
        args: { subagent_type: "reviewer", description: "Review SQLite persistence" },
        status: "success",
        output: "[Important] Missing fsync on probe file",
        subagent: null,
        duration_ms: 1500,
      },
      {
        id: "c-exp-1",
        name: "read_file",
        args: { file_path: "/frontend/src/App.tsx" },
        status: "running",
        output: "",
        subagent: "explorer",
        parent_id: "task-exp",
      },
      {
        id: "c-rev-1",
        name: "read_file",
        args: { file_path: "/backend/app/shared/config.py" },
        status: "success",
        output: "...",
        subagent: "reviewer",
        parent_id: "task-rev",
      },
    ];

    const blocks = groupToolCalls(records, {
      isStreaming: true,
      hasAssistantTextStarted: false,
      groupKeyPrefix: "stream",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].kind).toBe("subagent_group");
    if (blocks[0].kind === "subagent_group") {
      expect(blocks[0].isParallel).toBe(true);
      expect(blocks[0].runningCount).toBe(1);
      expect(blocks[0].items[0].status).toBe("running");
      expect(blocks[0].items[0].activeLabel).toBe("Reading App.tsx... · 1 tool call");
      expect(blocks[0].items[1].status).toBe("completed");
      expect(blocks[0].items[1].findingCounts?.important).toBe(1);
    }
  });
});
