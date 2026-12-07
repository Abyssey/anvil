import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { useArtifactsStore } from "@/features/agent";
import { ArtifactDrawer } from "@/features/agent/components/ArtifactDrawer";
import { AgentTrailView } from "@/features/trail/components/AgentTrailView";
import { resetAllStores } from "@/app/orchestration/workbenchActions";
import { streamSSE, type RawStreamEvent } from "../http";
import { sanitizeMermaidSvgToFragment } from "../markdown/mermaidRenderer";

afterEach(() => {
  vi.restoreAllMocks();
  resetAllStores();
});

describe("Audit frontend regressions", () => {
  it("ignores truncated SSE frames at EOF without emitting corrupt partial events (M-11)", async () => {
    const encoder = new TextEncoder();
    const chunks = [
      encoder.encode('event: token\ndata: {"text":"hello"}\n\n'),
      encoder.encode('event: artifact_updated\ndata: {"kind":'),
    ];
    let idx = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (idx < chunks.length) {
          controller.enqueue(chunks[idx++]);
        } else {
          controller.close();
        }
      },
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    );

    const events: RawStreamEvent[] = [];
    await streamSSE(
      "/api/sessions/s1/messages/stream",
      { content: "hi" },
      { baseUrl: "http://localhost:8001/v1", model: "local-coder", apiKey: "sk-123456", enableThinking: true },
      new AbortController().signal,
      (ev) => events.push(ev),
    );

    expect(events).toEqual([{ event: "token", data: { text: "hello" } }]);
  });

  it("blocks obfuscated @import/**/, <image>, and restores target=_blank on Mermaid SVG links (M-02)", () => {
    const rawSvg = [
      '\x3csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
      '  \x3cstyle>@import/**/url("http://evil.internal/leak.css"); .node { fill: url("http://evil.internal/bg.png"); }\x3c/style>',
      '  \x3cimage href="http://evil.internal/beacon.png" width="10" height="10" />',
      '  \x3ca href="https://example.com/docs">\x3ctext x="10" y="20">Docs\x3c/text>\x3c/a>',
      "\x3c/svg>",
    ].join("\n");
    const frag = sanitizeMermaidSvgToFragment(rawSvg);
    const styleText = frag.querySelector("style")?.textContent ?? "";
    expect(styleText).not.toContain("evil.internal");
    expect(frag.querySelector("image")).toBeNull();

    const anchor = frag.querySelector("a");
    expect(anchor).not.toBeNull();
    expect(anchor?.getAttribute("target")).toBe("_blank");
    expect(anchor?.getAttribute("rel")).toContain("noopener");
  });

  it("renders AgentTrailView Timeline and ArtifactDrawer tabs with valid ul > li lists and role=tabpanel (L-05)", () => {
    useArtifactsStore.setState({
      artifacts: { artifacts: [], walkthrough_plan: null },
      activeArtifactTab: "walkthrough",
    });

    const session = {
      id: "s1",
      project_id: "p1",
      title: "Trace A11y",
      workspace_path: "/repo",
      mode: "auto" as const,
      status: "idle" as const,
      pending_interrupt: null,
      created_at: "2026-11-28T00:00:00Z",
      updated_at: "2026-11-28T00:00:00Z",
    };

    const messages = [
      {
        id: "u1",
        session_id: "s1",
        role: "user" as const,
        content: "Check files",
        thinking: "",
        tool_calls: [],
        created_at: "2026-11-28T00:00:00Z",
      },
      {
        id: "a1",
        session_id: "s1",
        role: "assistant" as const,
        content: "Done",
        thinking: "",
        tool_calls: [
          {
            id: "tc1",
            name: "task",
            args: { subagent_type: "explorer" },
            output: "ok",
            status: "success",
            duration_ms: 120,
          },
          {
            id: "tc2",
            name: "read_file",
            args: { file_path: "/repo/a.py" },
            output: "x=1",
            status: "success",
            subagent: "explorer",
            parent_id: "tc1",
            duration_ms: 40,
          },
        ],
        trace: {
          duration_ms: 200,
          input_tokens: 100,
          output_tokens: 50,
          steps: [
            {
              step_index: 1,
              duration_ms: 200,
              input_tokens: 100,
              output_tokens: 50,
              has_thinking: false,
              tool_names: ["task"],
            },
          ],
        },
        created_at: "2026-11-28T00:00:01Z",
      },
    ];

    const { container } = render(
      <Theme theme={themes[defaultThemeSlug]}>
        <AgentTrailView
          workspacePath="/repo"
          workspaceInfo={null}
          activeProjectId="p1"
          activeSession={session}
          messages={messages}
          turnDurationsMs={{}}
          streamingAssistant={null}
          isStreaming={false}
          mode="auto"
          streamError={null}
          isRightDrawerOpen
          trailFocusNode={null}
          pinnedSkills={[]}
          installedSkills={[]}
          onCloseRightDrawer={vi.fn()}
          onJumpToDiff={vi.fn()}
        />
        <ArtifactDrawer
          activeSessionId="s1"
          isStreaming={false}
          isPlanReviewPending={false}
          onResumePlanReview={vi.fn()}
          onSaveArtifactToWorkspace={vi.fn().mockResolvedValue("/repo/ONBOARDING.md")}
          onJumpToDiffHunk={vi.fn().mockResolvedValue(undefined)}
        />
      </Theme>,
    );

    fireEvent.click(screen.getByRole("radio", { name: "Timeline" }));
    expect(screen.getByRole("tablist")).toBeInTheDocument();
    expect(screen.getByRole("tabpanel")).toBeInTheDocument();

    const uls = Array.from(container.querySelectorAll("ul"));
    expect(uls.length).toBeGreaterThan(0);
    for (const ul of uls) {
      const nonLiChildren = Array.from(ul.children).filter((el) => el.tagName !== "LI");
      expect(nonLiChildren).toHaveLength(0);
    }
  });
});
