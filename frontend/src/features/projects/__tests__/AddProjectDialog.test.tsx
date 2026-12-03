import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { ApiError } from "@/shared/http";
import { workspaceApi } from "@/features/workspace";
import { AddProjectDialog } from "../components/AddProjectDialog";
import { useProjectsStore } from "../store";

function renderAddProjectDialog(overrides: {
  onClose?: () => void;
  onSelectProject?: (id: string) => Promise<void>;
  onAddProject?: (path: string) => Promise<void>;
} = {}) {
  return render(
    <Theme theme={themes[defaultThemeSlug]}>
      <AddProjectDialog
        isOpen
        workspacePath="/home/dev/projects/existing"
        onClose={overrides.onClose ?? vi.fn()}
        onSelectProject={overrides.onSelectProject ?? vi.fn().mockResolvedValue(undefined)}
        onAddProject={overrides.onAddProject ?? vi.fn().mockResolvedValue(undefined)}
      />
    </Theme>,
  );
}

describe("AddProjectDialog new folder creation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useProjectsStore.getState().reset();
  });

  it("creates a new subfolder from the browse bar, navigates into it, and adds it as a project", async () => {
    const browseSpy = vi
      .spyOn(workspaceApi, "browseDirectories")
      .mockResolvedValueOnce({
        current_path: "/home/dev/projects",
        parent_path: "/home/dev",
        is_git_repo: false,
        branch: "",
        directories: [{ name: "existing", path: "/home/dev/projects/existing", is_git_repo: true }],
      })
      .mockResolvedValueOnce({
        current_path: "/home/dev/projects/fresh-service",
        parent_path: "/home/dev/projects",
        is_git_repo: false,
        branch: "",
        directories: [],
      });

    const createDirSpy = vi.spyOn(workspaceApi, "createDirectory").mockResolvedValue({
      path: "/home/dev/projects/fresh-service",
      name: "fresh-service",
      is_git_repo: false,
      branch: "",
    });

    const onAddProject = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    renderAddProjectDialog({ onAddProject, onClose });

    await waitFor(() => {
      expect(screen.getByText("/home/dev/projects")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "New Folder" }));

    const folderInput = screen.getByLabelText("New folder name");
    fireEvent.change(folderInput, { target: { value: "fresh-service" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(createDirSpy).toHaveBeenCalledWith("/home/dev/projects", "fresh-service");
      expect(browseSpy).toHaveBeenCalledWith("/home/dev/projects/fresh-service");
      expect(screen.getByDisplayValue("/home/dev/projects/fresh-service")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Add Project" }));

    await waitFor(() => {
      expect(onAddProject).toHaveBeenCalledWith("/home/dev/projects/fresh-service");
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("offers one-click folder creation when a typed child folder path does not exist yet", async () => {
    vi.spyOn(workspaceApi, "browseDirectories")
      .mockResolvedValueOnce({
        current_path: "/home/dev/projects",
        parent_path: "/home/dev",
        is_git_repo: false,
        branch: "",
        directories: [],
      })
      .mockRejectedValueOnce(
        new ApiError(400, "INVALID_WORKSPACE", "Workspace directory does not exist"),
      )
      .mockResolvedValueOnce({
        current_path: "/home/dev/projects/typed-new-app",
        parent_path: "/home/dev/projects",
        is_git_repo: false,
        branch: "",
        directories: [],
      });

    const createDirSpy = vi.spyOn(workspaceApi, "createDirectory").mockResolvedValue({
      path: "/home/dev/projects/typed-new-app",
      name: "typed-new-app",
      is_git_repo: false,
      branch: "",
    });

    renderAddProjectDialog();

    await waitFor(() => {
      expect(screen.getByDisplayValue("/home/dev/projects")).toBeInTheDocument();
    });

    const pathInput = screen.getByLabelText("Folder path");
    fireEvent.change(pathInput, { target: { value: "/home/dev/projects/typed-new-app" } });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));

    await waitFor(() => {
      expect(screen.getByText('Folder "typed-new-app" does not exist yet.')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Create Folder" }));

    await waitFor(() => {
      expect(createDirSpy).toHaveBeenCalledWith("/home/dev/projects", "typed-new-app");
      expect(screen.getByDisplayValue("/home/dev/projects/typed-new-app")).toBeInTheDocument();
    });
  });
});
