import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { ApiError } from "@/shared/http";
import { workspaceApi } from "../api";
import { FileExplorerDrawer } from "../components/FileExplorerDrawer";
import { useWorkspaceStore } from "../store";

describe("FileExplorerDrawer CRUD workflows", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useWorkspaceStore.getState().reset();
  });

  it("creates file & folder, edits/saves, moves/renames, deletes with confirmation, and surfaces WORKSPACE_BUSY", async () => {
    useWorkspaceStore.setState({
      workspacePath: "/repo",
      workspaceInfo: { path: "/repo", name: "repo", is_git_repo: true, branch: "main" },
    });

    vi.spyOn(workspaceApi, "getWorkspaceTree")
      .mockResolvedValueOnce([
        { name: "app.py", path: "app.py", is_dir: false, size: 12, children: [] },
      ])
      .mockResolvedValue([
        { name: "notes", path: "notes", is_dir: true, size: 0, children: [] },
        { name: "todo.md", path: "notes/todo.md", is_dir: false, size: 15, children: [] },
      ]);
    vi.spyOn(workspaceApi, "getWorkspaceDiff").mockResolvedValue({
      workspace_path: "/repo",
      branch: "main",
      git_head: "abc",
      files: [],
    });

    const createFolderSpy = vi.spyOn(workspaceApi, "createWorkspaceFolder").mockResolvedValue({
      name: "notes",
      path: "notes",
      is_dir: true,
      size: 0,
      children: [],
    });
    const writeFileSpy = vi
      .spyOn(workspaceApi, "writeWorkspaceFile")
      .mockResolvedValueOnce({
        path: "notes/todo.md",
        content: "",
        is_binary: false,
        truncated: false,
        size: 0,
      })
      .mockResolvedValueOnce({
        path: "notes/todo.md",
        content: "# Edited\n",
        is_binary: false,
        truncated: false,
        size: 9,
      });
    const moveSpy = vi.spyOn(workspaceApi, "moveWorkspaceEntry").mockResolvedValue({
      src_path: "notes/todo.md",
      dst_path: "notes/done.md",
    });
    vi.spyOn(workspaceApi, "getWorkspaceFile").mockResolvedValue({
      path: "notes/done.md",
      content: "# Edited\n",
      is_binary: false,
      truncated: false,
      size: 9,
    });
    const delSpy = vi
      .spyOn(workspaceApi, "deleteWorkspaceEntry")
      .mockRejectedValueOnce(new ApiError(409, "WORKSPACE_BUSY", "Agent is editing this workspace"))
      .mockResolvedValueOnce(undefined);

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <FileExplorerDrawer />
      </Theme>,
    );

    await screen.findByText("app.py");

    // 1. Create folder
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    const folderInput = await screen.findByLabelText("Relative workspace path");
    fireEvent.change(folderInput, { target: { value: "notes" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(createFolderSpy).toHaveBeenCalledWith("/repo", "notes"));

    // 2. Create file -> opens inline editor -> Save updates content
    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    const fileInput = await screen.findByLabelText("Relative workspace path");
    fireEvent.change(fileInput, { target: { value: "notes/todo.md" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() =>
      expect(writeFileSpy).toHaveBeenNthCalledWith(1, "/repo", "notes/todo.md", "", true),
    );
    const editor = await screen.findByLabelText("Edit notes/todo.md");
    fireEvent.change(editor, { target: { value: "# Edited\n" } });
    fireEvent.click(screen.getByRole("button", { name: "Save File" }));

    await waitFor(() =>
      expect(writeFileSpy).toHaveBeenNthCalledWith(2, "/repo", "notes/todo.md", "# Edited\n", false),
    );

    // 3. Rename / Move open file
    fireEvent.click(await screen.findByRole("button", { name: "Rename / Move file" }));
    const dstInput = await screen.findByLabelText("Destination path");
    fireEvent.change(dstInput, { target: { value: "notes/done.md" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Path" }));
    await waitFor(() =>
      expect(moveSpy).toHaveBeenCalledWith("/repo", "notes/todo.md", "notes/done.md"),
    );

    // 4. Delete conflict surfaces error banner -> back to tree
    fireEvent.click(await screen.findByRole("button", { name: "Delete file" }));
    const delDialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(delDialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(delSpy).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Back to Files" }));
    await screen.findByText("Agent is editing this workspace");
  });

  it("expands folders on click without invalid div-in-button nesting and preserves ancestor expansion when loading deep folders", async () => {
    useWorkspaceStore.setState({
      workspacePath: "/repo",
      workspaceInfo: { path: "/repo", name: "repo", is_git_repo: true, branch: "main" },
    });

    const treeSpy = vi
      .spyOn(workspaceApi, "getWorkspaceTree")
      .mockResolvedValueOnce([
        {
          name: "frontend",
          path: "frontend",
          is_dir: true,
          size: 0,
          children: [
            { name: "deep", path: "frontend/deep", is_dir: true, size: 0, children: [] },
            { name: "package.json", path: "frontend/package.json", is_dir: false, size: 42, children: [] },
          ],
        },
      ])
      .mockResolvedValueOnce([
        { name: "leaf.ts", path: "frontend/deep/leaf.ts", is_dir: false, size: 10, children: [] },
      ]);

    const { container } = render(
      <Theme theme={themes[defaultThemeSlug]}>
        <FileExplorerDrawer />
      </Theme>,
    );

    const frontendRow = await screen.findByRole("treeitem", { name: "frontend" });
    expect(screen.queryByRole("treeitem", { name: "package.json" })).not.toBeInTheDocument();

    // Clicking the folder toggle expands and reveals its children.
    fireEvent.click(within(frontendRow).getByRole("button", { name: "Toggle children" }));
    const pkgItem = await screen.findByRole("treeitem", { name: "package.json" });
    expect(pkgItem).toBeInTheDocument();

    // ContextMenu triggerAs="span" avoids invalid <div> descendants inside <button> file rows.
    const pkgButton = within(pkgItem).getByRole("button", { name: "package.json" });
    expect(pkgButton.querySelector("div")).toBeNull();
    expect(container.querySelector("span > div")).toBeNull();

    // Clicking a depth-truncated folder lazily fetches children and keeps parent 'frontend' expanded.
    const deepItem = screen.getByRole("treeitem", { name: "deep" });
    fireEvent.click(within(deepItem).getByRole("button", { name: "deep" }));
    await waitFor(() => expect(treeSpy).toHaveBeenCalledWith("/repo", "frontend/deep", 3));
    expect(await screen.findByRole("treeitem", { name: "leaf.ts" })).toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: "package.json" })).toBeInTheDocument();
  });
});
