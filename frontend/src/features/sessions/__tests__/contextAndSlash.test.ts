import { describe, expect, it } from "vitest";
import { inferModelContextWindow, resolveContextWindow } from "@/shared/settings";
import { computeContextUsage, formatCompactTokenCount } from "../contextUsage";
import {
  applySlashCompletion,
  buildSlashCommandList,
  filterSlashCommands,
  getCompletedLeadingSlashNames,
  getSlashQuery,
  parseSlashCommandInvocation,
  toggleSlashTriggerDraft,
} from "../slashCommands";
import type { ChatMessage } from "../types";

function makeMsg(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: overrides.id ?? "m-1",
    session_id: "sess-1",
    role: overrides.role ?? "user",
    content: overrides.content ?? "",
    thinking: overrides.thinking ?? "",
    tool_calls: overrides.tool_calls ?? [],
    created_at: overrides.created_at ?? "2026-12-03T00:00:00Z",
    trace: overrides.trace ?? null,
    compaction: overrides.compaction ?? null,
  };
}

describe("context usage estimation and slash commands", () => {
  it("resolves model context window defaults and custom overrides", () => {
    expect(inferModelContextWindow("gemini-2.5-pro")).toBe(1_000_000);
    expect(inferModelContextWindow("claude-sonnet-4")).toBe(200_000);
    expect(inferModelContextWindow("gpt-5-codex")).toBe(200_000);
    expect(inferModelContextWindow("local-coder")).toBe(128_000);
    expect(resolveContextWindow({ model: "local-coder", contextWindow: 64000 })).toBe(64000);
    expect(resolveContextWindow({ model: "gemini-2.5-pro", contextWindow: null })).toBe(1_000_000);
  });

  it("prefers latest root step token telemetry and respects compaction boundaries", () => {
    const messages: ChatMessage[] = [
      makeMsg({ id: "u1", role: "user", content: "Inspect codebase" }),
      makeMsg({
        id: "a1",
        role: "assistant",
        content: "Done inspecting.",
        trace: {
          duration_ms: 800,
          input_tokens: 9000,
          output_tokens: 400,
          steps: [
            {
              step_index: 1,
              duration_ms: 400,
              input_tokens: 4500,
              output_tokens: 200,
              has_thinking: false,
              tool_names: ["task"],
              subagent: null,
            },
            {
              step_index: 2,
              duration_ms: 300,
              input_tokens: 2000,
              output_tokens: 100,
              has_thinking: false,
              tool_names: ["read_file"],
              subagent: "explorer",
            },
            {
              step_index: 3,
              duration_ms: 100,
              input_tokens: 6400,
              output_tokens: 150,
              has_thinking: false,
              tool_names: [],
              subagent: null,
            },
          ],
        },
      }),
    ];

    const exact = computeContextUsage(messages, null, 10_000);
    expect(exact.source).toBe("exact");
    expect(exact.usedTokens).toBe(6550);
    expect(exact.percent).toBe(66);
    expect(exact.status).toBe("neutral");
    expect(exact.hasCompactableHistory).toBe(true);

    const compactedMsgs: ChatMessage[] = [
      ...messages,
      makeMsg({
        id: "c1",
        role: "assistant",
        content: "## Summary\nKeeping core rules.",
        compaction: { before_tokens: 6550, after_tokens: 1400, compacted_messages: 2 },
      }),
    ];
    const postCompact = computeContextUsage(compactedMsgs, null, 10_000);
    expect(postCompact.source).toBe("estimated");
    expect(postCompact.usedTokens).toBe(1400);
    expect(postCompact.percent).toBe(14);
    expect(postCompact.hasCompactableHistory).toBe(false);
    expect(formatCompactTokenCount(1400)).toBe("1.4K");
    expect(formatCompactTokenCount(128_000)).toBe("128K");
  });

  it("treats built-in slash commands separately and scales uniformly across dynamic skills + chained slashes", () => {
    const items = buildSlashCommandList([
      { name: "grill-me", description: "Built-in grill-me" },
      { name: "ui-improve", description: "UI quality guard skill" },
      { name: "verify", description: "Verification skill" },
    ]);
    expect(items.map((i) => ({ name: i.name, kind: i.kind }))).toEqual([
      { name: "btw", kind: "command" },
      { name: "fork", kind: "command" },
      { name: "review", kind: "command" },
      { name: "compact", kind: "command" },
      { name: "plan", kind: "command" },
      { name: "grill-me", kind: "skill" },
      { name: "ui-improve", kind: "skill" },
      { name: "verify", kind: "skill" },
    ]);
    expect(getSlashQuery("/co")).toBe("co");
    expect(getSlashQuery("/compact focus")).toBeNull();
    expect(getSlashQuery("hello /co")).toBeNull();
    expect(getSlashQuery("/plan /ui")).toBe("ui");
    expect(getSlashQuery("/plan /")).toBe("");
    expect(getCompletedLeadingSlashNames("/plan /ui")).toEqual(new Set(["plan"]));
    expect(
      filterSlashCommands(items, "p", new Set(["plan"])).map((i) => i.name),
    ).toEqual(["compact", "ui-improve"]);
    expect(applySlashCompletion("/plan /ui", "/ui-improve")).toBe("/plan /ui-improve ");
    expect(applySlashCompletion("/ui", "/ui-improve")).toBe("/ui-improve ");
    expect(toggleSlashTriggerDraft("", false)).toBe("/");
    expect(toggleSlashTriggerDraft("/", true)).toBe("");
    expect(toggleSlashTriggerDraft("/plan ", false)).toBe("/plan /");
    expect(toggleSlashTriggerDraft("/plan /ui", true)).toBe("/plan ");

    expect(parseSlashCommandInvocation("/compact JWT 예외만 남겨줘")).toEqual({
      kind: "compact",
      focus: "JWT 예외만 남겨줘",
    });
    expect(parseSlashCommandInvocation("/plan auth 리팩터링")).toEqual({
      kind: "plan",
      prompt: "auth 리팩터링",
    });
    expect(parseSlashCommandInvocation("/grill-me")).toBeNull();
    expect(parseSlashCommandInvocation("/ui-improve")).toBeNull();
    expect(parseSlashCommandInvocation("/verify run tests")).toBeNull();
  });
});
