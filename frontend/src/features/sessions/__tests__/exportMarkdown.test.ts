import { describe, expect, it } from "vitest";
import { formatSessionMarkdown } from "../exportMarkdown";
import type { ChatMessage, Session } from "../types";

const SAMPLE_SESSION: Session = {
  id: "sess-export-1234",
  title: "Refactor Auth",
  workspace_path: "/repo",
  workspace_kind: "worktree",
  worktree_branch: "worktree-sess-exp",
  mode: "plan",
  status: "idle",
  pending_interrupt: null,
  created_at: "2026-12-07T00:00:00Z",
  updated_at: "2026-12-07T00:00:00Z",
};

const SAMPLE_MESSAGES: ChatMessage[] = [
  {
    id: "m1",
    session_id: SAMPLE_SESSION.id,
    role: "user",
    content: "Inspect auth middleware",
    thinking: "",
    tool_calls: [],
    created_at: "2026-12-07T00:01:00Z",
  },
  {
    id: "m2",
    session_id: SAMPLE_SESSION.id,
    role: "assistant",
    content: "Auth middleware looks clean.",
    thinking: "Checked token parser",
    tool_calls: [
      {
        id: "tc1",
        name: "read_file",
        args: { file_path: "/auth.py" },
        output: "ok",
        status: "success",
        duration_ms: 14,
      },
    ],
    changed_files: ["auth.py"],
    created_at: "2026-12-07T00:01:05Z",
  },
];

describe("formatSessionMarkdown", () => {
  it("formats a complete GFM transcript including reasoning, tool calls, and worktree metadata", () => {
    const md = formatSessionMarkdown(SAMPLE_SESSION, SAMPLE_MESSAGES);
    expect(md).toContain("# Refactor Auth");
    expect(md).toContain("worktree-sess-exp");
    expect(md).toContain("<summary>Reasoning</summary>");
    expect(md).toContain("Checked token parser");
    expect(md).toContain("`read_file` — `/auth.py` [success] (14ms)");
    expect(md).toContain("Auth middleware looks clean.");
    expect(md).toContain("Changed files: `auth.py`");
  });
});
