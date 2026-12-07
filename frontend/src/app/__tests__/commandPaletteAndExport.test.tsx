import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { type ChatMessage, type Session, useSessionsStore } from "@/features/sessions";
import { useWorkspaceStore, workspaceApi } from "@/features/workspace";
import { WorkbenchCommandPalette } from "@/app/shell/WorkbenchCommandPalette";
import { useWorkbenchUiStore } from "@/app/workbenchUiStore";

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
];

describe("WorkbenchCommandPalette", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useSessionsStore.getState().reset();
    useWorkspaceStore.getState().reset();
    useWorkbenchUiStore.getState().reset();
  });

  it("bootstraps Quick Actions and Sessions, searches workspace files/code, and jumps to file preview", async () => {
    useWorkspaceStore.setState({ workspacePath: "/repo" });
    useSessionsStore.setState({
      sessions: [SAMPLE_SESSION],
      activeSession: SAMPLE_SESSION,
      messages: SAMPLE_MESSAGES,
    });
    const searchSpy = vi.spyOn(workspaceApi, "searchWorkspace").mockResolvedValue({
      workspace_path: "/repo",
      query: "auth",
      truncated: false,
      matches: [
        { path: "src/auth.ts", kind: "file", text: "" },
        { path: "src/auth.ts", line: 12, kind: "content", text: "export function verifyAuth() {" },
      ],
    });
    const onOpenChange = vi.fn();

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <WorkbenchCommandPalette isOpen onOpenChange={onOpenChange} />
      </Theme>,
    );

    expect(await screen.findByText("New Session")).toBeInTheDocument();
    expect(screen.getByText("Refactor Auth")).toBeInTheDocument();

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "auth" } });

    await waitFor(() =>
      expect(searchSpy).toHaveBeenCalledWith("/repo", "auth", 35, expect.anything()),
    );
    const fileResult = await screen.findByText("src/auth.ts:12");
    fireEvent.click(fileResult);

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(useWorkbenchUiStore.getState().rightDrawerTab).toBe("files");
    expect(useWorkspaceStore.getState().fileFocus?.path).toBe("src/auth.ts");
  });
});
