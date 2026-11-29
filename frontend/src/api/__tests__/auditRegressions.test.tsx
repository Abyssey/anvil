import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "../client";
import type { StreamEvent } from "../types";
import { sanitizeMermaidSvgToFragment } from "../../utils/mermaidRenderer";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Audit frontend regressions", () => {
  it("ignores truncated SSE frames at EOF without emitting corrupt partial events (M-11)", async () => {
    const encoder = new TextEncoder();
    const chunks = [
      encoder.encode('event: token\ndata: {"text":"hello"}\n\n'),
      // Truncated mid-JSON frame without trailing blank line (network drop)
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

    const events: StreamEvent[] = [];
    await apiClient.streamSSE(
      "/api/sessions/s1/messages/stream",
      { content: "hi" },
      { baseUrl: "http://localhost:8001/v1", model: "qwen", apiKey: "sk-123456", enableThinking: true },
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

  it("renders AgentTrailView Timeline and ArtifactDrawer tabs with valid ul > li lists and role=tabpanel (L-05)", async () => {
    const wsMod = await import("../../state/workspaceContext");
    vi.spyOn(wsMod, "useWorkspace").mockReturnValue({
      state: {
        projects: [],
        activeProjectId: "p1",
        sessions: [],
        activeSession: {
          id: "s1",
          project_id: "p1",
          title: "Trace A11y",
          workspace_path: "/repo",
          mode: "auto",
          status: "idle",
          pending_interrupt: null,
          created_at: "2026-11-28T00:00:00Z",
          updated_at: "2026-11-28T00:00:00Z",
        },
        messages: [
          {
            id: "u1",
            session_id: "s1",
            role: "user",
            content: "Check files",
            thinking: "",
            tool_calls: [],
            created_at: "2026-11-28T00:00:00Z",
          },
          {
            id: "a1",
            session_id: "s1",
            role: "assistant",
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
        ],
        turnDurationsMs: {},
        hasMoreMessages: false,
        isLoadingOlderMessages: false,
        streamingAssistant: null,
        isStreaming: false,
        queuedMessages: [],
        isQueuePaused: false,
        artifacts: { artifacts: [], walkthrough_plan: null },
        diff: null,
        diffFocus: null,
        workspacePath: "/repo",
        workspaceInfo: null,
        workspaceError: null,
        mode: "auto",
        settings: { baseUrl: "", model: "", apiKey: "", enableThinking: true },
        workspaceView: "trail",
        rightDrawerTab: "artifacts",
        activeArtifactTab: "walkthrough",
        settingsOpen: false,
        addProjectOpen: false,
        skillsOpen: false,
        memoryOpen: false,
        installedSkills: [],
        pinnedSkills: [],
        rewoundDraft: null,
        streamError: null,
        treeRevision: 0,
      },
      actions: {
        openRightDrawer: vi.fn(),
        setWorkspaceView: vi.fn(),
        setActiveArtifactTab: vi.fn(),
        jumpToDiffHunk: vi.fn(),
        setMode: vi.fn(),
        sendMessage: vi.fn(),
        stopStream: vi.fn(),
      } as unknown as ReturnType<typeof wsMod.useWorkspace>["actions"],
      meta: { configured: true },
    });

    const { Theme } = await import("@astryxdesign/core/theme");
    const { defaultThemeSlug, themes } = await import("../../astryx-themes");
    const { AgentTrailView } = await import("../../components/trace/AgentTrailView");
    const { ArtifactDrawer } = await import("../../components/artifacts/ArtifactDrawer");
    const { fireEvent } = await import("@testing-library/react");

    const { container } = render(
      <Theme theme={themes[defaultThemeSlug]}>
        <AgentTrailView />
        <ArtifactDrawer />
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
