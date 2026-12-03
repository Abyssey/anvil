import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { workspaceApi } from "../api";
import { DiffDrawer } from "../components/DiffDrawer";
import { useWorkspaceStore } from "../store";
import type { WorkspaceDiff } from "../types";

const DIFF_A: WorkspaceDiff = {
  workspace_path: "/repo-a",
  branch: "main",
  git_head: "abc123",
  files: [
    {
      path: "backend/app.py",
      status: "modified",
      hunks: [
        {
          name: "+1",
          path: "backend/app.py",
          header: "@@ -1,1 +1,1 @@",
          old_start: 1,
          old_count: 1,
          new_start: 1,
          new_count: 1,
          lines: ["-a = 1", "+a = 2"],
        },
      ],
    },
    {
      path: "frontend/App.tsx",
      status: "modified",
      hunks: [
        {
          name: "+1",
          path: "frontend/App.tsx",
          header: "@@ -1,1 +1,1 @@",
          old_start: 1,
          old_count: 1,
          new_start: 1,
          new_count: 1,
          lines: ["-x", "+y"],
        },
      ],
    },
  ],
};

function seedRepoA() {
  useWorkspaceStore.setState({
    workspacePath: "/repo-a",
    workspaceInfo: { path: "/repo-a", name: "repo-a", is_git_repo: true, branch: "main" },
    diff: DIFF_A,
    diffFocus: null,
  });
}

describe("DiffDrawer + Workbench theme", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useWorkspaceStore.getState().reset();
  });

  it("uses workbench as the default Astryx theme", () => {
    expect(defaultThemeSlug).toBe("workbench");
    expect(themes.workbench).toBeDefined();
  });

  it("infers syntax language on CodeBlock and resets selectedPath on session/workspace switch", () => {
    seedRepoA();
    const onRevert = vi.fn().mockResolvedValue(undefined);
    const { container, rerender } = render(
      <Theme theme={themes[defaultThemeSlug]}>
        <DiffDrawer activeSessionId="sess-1" isStreaming={false} onRevertDiffFiles={onRevert} />
      </Theme>,
    );

    const codeBlock = container.querySelector(".astryx-code-block");
    expect(codeBlock).toHaveAttribute("data-language", "python");

    fireEvent.click(screen.getByText("frontend/App.tsx"));
    expect(container.querySelector(".astryx-code-block")).toHaveAttribute("data-language", "tsx");

    useWorkspaceStore.setState({
      workspacePath: "/repo-b",
      diff: {
        workspace_path: "/repo-b",
        branch: "main",
        git_head: "def456",
        files: [
          {
            path: "cmd/main.go",
            status: "modified",
            hunks: [
              {
                name: "+1",
                path: "cmd/main.go",
                header: "@@ -1,1 +1,1 @@",
                old_start: 1,
                old_count: 1,
                new_start: 1,
                new_count: 1,
                lines: ["-a", "+b"],
              },
            ],
          },
          {
            path: "frontend/App.tsx",
            status: "modified",
            hunks: [
              {
                name: "+1",
                path: "frontend/App.tsx",
                header: "@@ -1,1 +1,1 @@",
                old_start: 1,
                old_count: 1,
                new_start: 1,
                new_count: 1,
                lines: ["-c", "+d"],
              },
            ],
          },
        ],
      },
      diffFocus: null,
    });

    rerender(
      <Theme theme={themes[defaultThemeSlug]}>
        <DiffDrawer activeSessionId="sess-2" isStreaming={false} onRevertDiffFiles={onRevert} />
      </Theme>,
    );

    expect(container.querySelector(".astryx-code-block")).toHaveAttribute("data-language", "go");
  });

  it("confirms via AlertDialog before reverting a single file or discarding all working-tree changes", async () => {
    seedRepoA();
    const onRevert = vi.fn().mockResolvedValue(undefined);

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <DiffDrawer activeSessionId="sess-1" isStreaming={false} onRevertDiffFiles={onRevert} />
      </Theme>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Revert File" }));
    const fileDialog = screen.getByRole("alertdialog");
    expect(fileDialog).toHaveTextContent("Revert backend/app.py?");
    fireEvent.click(screen.getAllByRole("button", { name: "Revert File" }).at(-1)!);

    await waitFor(() => {
      expect(onRevert).toHaveBeenCalledWith(["backend/app.py"]);
    });

    fireEvent.click(screen.getByRole("button", { name: "Discard All" }));
    const allDialog = screen.getByRole("alertdialog");
    expect(allDialog).toHaveTextContent("Discard all working tree changes?");
    fireEvent.click(screen.getAllByRole("button", { name: "Discard All" }).at(-1)!);

    await waitFor(() => {
      expect(onRevert).toHaveBeenCalledWith(undefined);
    });
  });

  it("explains that diff requires a Git repository when workspace is not a Git repo", () => {
    useWorkspaceStore.setState({
      workspacePath: "/plain-folder",
      workspaceInfo: { path: "/plain-folder", name: "plain-folder", is_git_repo: false, branch: "" },
      diff: { workspace_path: "/plain-folder", branch: "", git_head: "", files: [] },
      diffFocus: null,
    });

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <DiffDrawer activeSessionId="sess-1" isStreaming={false} onRevertDiffFiles={vi.fn()} />
      </Theme>,
    );

    expect(screen.getByText("Working tree diff requires a Git repository.")).toBeInTheDocument();
    expect(screen.queryByText("Working tree is clean.")).not.toBeInTheDocument();
  });

  it("opens context menu Download on right-click and disables Download for deleted files", async () => {
    const dlSpy = vi.spyOn(workspaceApi, "downloadWorkspaceFile").mockResolvedValue(undefined);
    useWorkspaceStore.setState({
      workspacePath: "/repo-a",
      workspaceInfo: { path: "/repo-a", name: "repo-a", is_git_repo: true, branch: "main" },
      diff: {
        workspace_path: "/repo-a",
        branch: "main",
        git_head: "abc123",
        files: [
          ...DIFF_A.files,
          { path: "old/removed.py", status: "deleted", hunks: [] },
        ],
      },
      diffFocus: null,
    });

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <DiffDrawer activeSessionId="sess-1" isStreaming={false} onRevertDiffFiles={vi.fn()} />
      </Theme>,
    );

    fireEvent.contextMenu(screen.getByText("backend/app.py"));
    const dlItem = await screen.findByRole("menuitem", { name: "Download" });
    fireEvent.click(dlItem);
    await waitFor(() => {
      expect(dlSpy).toHaveBeenCalledWith("/repo-a", "backend/app.py");
    });

    fireEvent.contextMenu(screen.getByText("old/removed.py"));
    const disabledItem = await screen.findByRole("menuitem", { name: "Download" });
    expect(disabledItem).toHaveAttribute("aria-disabled", "true");
  });
});
