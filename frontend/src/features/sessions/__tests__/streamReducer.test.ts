import { describe, expect, it } from "vitest";
import {
  applyStreamEvent,
  createInitialStreamingState,
  formatOptimisticQaSummary,
  mergeFinalSessionMessages,
  mergeMessagePage,
  parseLeadingSkillMentions,
} from "../streamReducer";
import type { ChatMessage } from "../types";

const msg = (id: string, role: "user" | "assistant", sessionId = "s1"): ChatMessage => ({
  id,
  session_id: sessionId,
  role,
  content: id,
  thinking: "",
  tool_calls: [],
  created_at: "2026-12-03T00:00:00.000Z",
});

describe("streamReducer", () => {
  it("applies thinking, model_step, token, tool_start/end, and steer_applied deterministically", () => {
    const toolStartedAt = new Map<string, number>();
    let draft = createInitialStreamingState(1000);

    draft = applyStreamEvent(draft, { event: "thinking", data: { text: "Inspecting layout " } })!;
    expect(draft.thinking).toBe("Inspecting layout ");

    draft = applyStreamEvent(draft, {
      event: "model_step",
      data: {
        step_index: 1,
        duration_ms: 420,
        input_tokens: 100,
        output_tokens: 25,
        tool_names: ["read_file"],
        tool_call_ids: ["tc-1"],
      },
    })!;
    expect(draft.stepThinkingCursor).toBe("Inspecting layout ".length);
    expect(draft.steps).toHaveLength(1);
    expect(draft.steps?.[0].thinking).toBe("Inspecting layout");
    expect(draft.steps?.[0].has_thinking).toBe(true);

    draft = applyStreamEvent(
      draft,
      { event: "tool_start", data: { id: "tc-1", name: "read_file", args: { file_path: "a.ts" } } },
      { nowMs: 1500, toolStartedAt },
    )!;
    expect(draft.toolCalls).toHaveLength(1);
    expect(draft.toolCalls[0].status).toBe("running");

    draft = applyStreamEvent(
      draft,
      { event: "tool_end", data: { id: "tc-1", output: "ok", status: "success" } },
      { nowMs: 1820, toolStartedAt },
    )!;
    expect(draft.toolCalls[0].output).toBe("ok");
    expect(draft.toolCalls[0].duration_ms).toBe(320);

    draft = applyStreamEvent(draft, { event: "token", data: { text: "Done." } })!;
    draft = applyStreamEvent(draft, { event: "token", data: { text: " Ready." } })!;
    expect(draft.content).toBe("Done. Ready.");
    expect(draft.textSplitAfterIndices).toEqual([1]);
    expect(draft.hasTrailingAssistantText).toBe(true);

    const steered = applyStreamEvent(
      draft,
      { event: "steer_applied", data: {} },
      { nowMs: 2500 },
    )!;
    expect(steered.startedAtMs).toBe(2500);
    expect(steered.content).toBe("");
    expect(steered.toolCalls).toEqual([]);
  });

  it("merges paginated older messages and preserves older prefix across final refresh", () => {
    const older = [msg("m1", "user"), msg("m2", "assistant")];
    const current = [msg("m2", "assistant"), msg("local-temp", "user"), msg("m3", "user")];
    const mergedPage = mergeMessagePage(current, older);
    expect(mergedPage.map((m) => m.id)).toEqual(["m1", "m2", "local-temp", "m3"]);

    const refreshed = mergeFinalSessionMessages(mergedPage, "s1", [msg("m3", "user"), msg("m4", "assistant")]);
    expect(refreshed.preservedOlderCount).toBe(2);
    expect(refreshed.merged.map((m) => m.id)).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("formats optimistic QA summary for single, multi, and skipped decisions", () => {
    const questions = [
      { question: "DB?", options: [{ label: "SQLite" }] },
      { question: "Mode?", options: [{ label: "Auto" }] },
    ];
    expect(
      formatOptimisticQaSummary([questions[0]], "skip", []),
    ).toBe("Q. DB?\nA. (skipped — using recommended option)");

    expect(
      formatOptimisticQaSummary(questions, "answer", [
        { question: "DB?", selected_option: "SQLite", skipped: false },
        { question: "Mode?", custom_text: "Strict", skipped: false },
      ]),
    ).toBe("1. Q. DB?\n   A. SQLite\n2. Q. Mode?\n   A. Strict");
  });

  it("extracts leading installed skill mentions without stripping literal fallback", () => {
    expect(parseLeadingSkillMentions("/ui-verify /astryx check layout", ["ui-verify", "astryx"])).toEqual({
      cleanedContent: "check layout",
      mentionedSkills: ["ui-verify", "astryx"],
    });
    expect(parseLeadingSkillMentions("/unknown hello", ["ui-verify"])).toEqual({
      cleanedContent: "/unknown hello",
      mentionedSkills: [],
    });
    expect(parseLeadingSkillMentions("/astryx   ", ["astryx"])).toEqual({
      cleanedContent:
        "Follow the instructions in the selected /astryx skill(s) for this workspace and conversation context.",
      mentionedSkills: ["astryx"],
    });
    expect(parseLeadingSkillMentions("/ui-improve /grill-me", ["ui-improve", "grill-me"])).toEqual({
      cleanedContent:
        "Follow the instructions in the selected /ui-improve, /grill-me skill(s) for this workspace and conversation context.",
      mentionedSkills: ["ui-improve", "grill-me"],
    });
  });
});
