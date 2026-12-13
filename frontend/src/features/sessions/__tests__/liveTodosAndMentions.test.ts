import { beforeEach, describe, expect, it } from "vitest";
import {
  extractLatestTodos,
  useBtwStore,
} from "../index";
import {
  buildSlashCommandList,
  parseSlashCommandInvocation,
  type SlashCommandItem,
} from "../slashCommands";
import {
  applyMentionCompletion,
  extractMentionedPaths,
  getActiveMention,
  toggleMentionTriggerDraft,
} from "../mentionParser";
import type { ChatMessage, StreamingAssistantDraft } from "../types";

function makeAssistantMessage(
  id: string,
  todos: Array<{ content: string; status: string }>,
): ChatMessage {
  return {
    id,
    session_id: "sess-1",
    role: "assistant",
    content: "ok",
    thinking: "",
    tool_calls: [
      {
        id: `tc-${id}`,
        name: "write_todos",
        args: { todos },
        output: "",
        status: "done",
      },
    ],
    created_at: "2026-12-11T00:00:00Z",
  };
}

describe("extractLatestTodos", () => {
  it("prioritizes streaming write_todos calls over persisted assistant messages", () => {
    const persisted = [
      makeAssistantMessage("m1", [
        { content: "스캔", status: "pending" },
        { content: "수정", status: "pending" },
      ]),
    ];
    const draft: StreamingAssistantDraft = {
      thinking: "",
      content: "",
      toolCalls: [
        {
          id: "tc-live",
          name: "write_todos",
          args: {
            todos: [
              { content: "스캔", status: "completed" },
              { content: "수정", status: "in_progress" },
              { content: "테스트", status: "pending" },
            ],
          },
          status: "done",
          output: "",
        },
      ],
      startedAtMs: 1_000,
    };

    const summary = extractLatestTodos(persisted, draft);
    expect(summary).not.toBeNull();
    expect(summary?.completedCount).toBe(1);
    expect(summary?.totalCount).toBe(3);
    expect(summary?.progressPct).toBe(33);
    expect(summary?.activeItem?.content).toBe("수정");
  });

  it("returns null when no write_todos tool call has items", () => {
    expect(extractLatestTodos([], null)).toBeNull();
  });
});

describe("mentionParser", () => {
  it("detects trailing @mention query only at start or after whitespace", () => {
    expect(getActiveMention("@back")).toEqual({ query: "back", start: 0, end: 5 });
    expect(getActiveMention("inspect @src/app.ts")).toEqual({
      query: "src/app.ts",
      start: 8,
      end: 19,
    });
    expect(getActiveMention("foo@bar")).toBeNull();
    expect(getActiveMention("@done already")).toBeNull();
  });

  it("applies completion, toggles @ trigger, and extracts unique safe paths", () => {
    expect(applyMentionCompletion("fix @src/co", "src/core.ts")).toBe("fix @src/core.ts ");
    expect(toggleMentionTriggerDraft("hello", false)).toBe("hello @");
    expect(toggleMentionTriggerDraft("hello @fi", true)).toBe("hello ");
    expect(
      extractMentionedPaths("check @src/a.ts, @src/b.ts and @src/a.ts plus @../secret"),
    ).toEqual(["src/a.ts", "src/b.ts"]);
  });
});

describe("slashCommands & useBtwStore", () => {
  beforeEach(() => {
    useBtwStore.getState().reset();
  });

  it("parses /btw, /fork, /review, /compact, and /plan commands", () => {
    expect(parseSlashCommandInvocation("/btw 이 함수 왜 느려?")).toEqual({
      kind: "btw",
      question: "이 함수 왜 느려?",
    });
    expect(parseSlashCommandInvocation("/fork 실험 분기")).toEqual({
      kind: "fork",
      title: "실험 분기",
    });
    expect(parseSlashCommandInvocation("/review 보안 점검")).toEqual({
      kind: "review",
      focus: "보안 점검",
    });
    expect(buildSlashCommandList([]).map((c: SlashCommandItem) => c.command)).toEqual([
      "/btw",
      "/fork",
      "/review",
      "/compact",
      "/plan",
    ]);
  });

  it("tracks ephemeral /btw state per session independently", () => {
    const store = useBtwStore.getState();
    store.startBtw("s-1", "why?");
    store.appendBtwEvent("s-1", "thinking", { text: "checking..." });
    store.appendBtwEvent("s-1", "token", { text: "because X" });
    store.appendBtwEvent("s-1", "done", {});

    expect(useBtwStore.getState().btwBySession["s-1"]).toMatchObject({
      question: "why?",
      thinking: "checking...",
      answer: "because X",
      isStreaming: false,
      error: null,
    });

    store.dismissBtw("s-1");
    expect(useBtwStore.getState().btwBySession["s-1"]).toBeUndefined();
  });
});
