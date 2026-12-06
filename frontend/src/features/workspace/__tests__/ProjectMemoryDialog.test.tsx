import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { projectsApi } from "../projectsApi";
import { ProjectMemoryDialog } from "../components/ProjectMemoryDialog";
import { useProjectsStore } from "../projectsStore";

function seedAlphaProject() {
  useProjectsStore.setState({
    projects: [
      {
        id: "proj-alpha",
        name: "alpha-service",
        path: "/work/alpha-service",
        is_git_repo: true,
        branch: "main",
        created_at: "2026-11-22T00:00:00Z",
        updated_at: "2026-11-22T00:00:00Z",
      },
    ],
    activeProjectId: "proj-alpha",
  });
}

function renderMemoryDialog() {
  return render(
    <Theme theme={themes[defaultThemeSlug]}>
      <ProjectMemoryDialog
        isOpen
        workspacePath="/work/alpha-service"
        workspaceName="alpha-service"
        onClose={vi.fn()}
      />
    </Theme>,
  );
}

describe("ProjectMemoryDialog", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useProjectsStore.getState().reset();
  });

  it("loads project memory, shows isolation and repo AGENTS.md badges, edits, saves, and clears", async () => {
    seedAlphaProject();
    const getSpy = vi.spyOn(projectsApi, "getProjectMemory").mockResolvedValue({
      project_id: "proj-alpha",
      content: "# Alpha Notes\nRun pytest -q",
      updated_at: "2026-11-22T00:00:00Z",
      has_repo_agents_md: true,
      max_bytes: 32 * 1024,
    });
    const updateSpy = vi.spyOn(projectsApi, "updateProjectMemory").mockResolvedValue({
      project_id: "proj-alpha",
      content: "# Alpha Notes\nAlways use ruff.",
      updated_at: "2026-11-22T01:00:00Z",
      has_repo_agents_md: true,
      max_bytes: 32 * 1024,
    });
    const clearSpy = vi.spyOn(projectsApi, "clearProjectMemory").mockResolvedValue(undefined);

    renderMemoryDialog();

    await screen.findByDisplayValue(/Run pytest -q/);
    expect(getSpy).toHaveBeenCalledWith("proj-alpha");
    expect(screen.getByText(/Project Memory · alpha-service/)).toBeInTheDocument();
    expect(screen.getByText("Project-scoped")).toBeInTheDocument();
    expect(screen.getByText("Repo AGENTS.md detected")).toBeInTheDocument();

    const textarea = screen.getByRole("textbox", { name: /Project memory/i });
    fireEvent.change(textarea, { target: { value: "# Alpha Notes\nAlways use ruff." } });

    const saveBtn = screen.getByRole("button", { name: "Save" });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith("proj-alpha", "# Alpha Notes\nAlways use ruff.");
    });
    await screen.findByText("Project memory saved.");

    fireEvent.click(screen.getByRole("button", { name: "Clear Memory" }));
    expect(clearSpy).not.toHaveBeenCalled();
    const clearDialog = screen.getByRole("alertdialog");
    fireEvent.click(within(clearDialog).getByRole("button", { name: "Clear Memory" }));

    await waitFor(() => {
      expect(clearSpy).toHaveBeenCalledWith("proj-alpha");
    });
    await screen.findByText("Project memory cleared.");
    expect(textarea).toHaveValue("");
  });

  it("shows No repo AGENTS.md badge and blocks saving when exceeding max_bytes", async () => {
    seedAlphaProject();
    vi.spyOn(projectsApi, "getProjectMemory").mockResolvedValue({
      project_id: "proj-alpha",
      content: "",
      updated_at: null,
      has_repo_agents_md: false,
      max_bytes: 16,
    });

    renderMemoryDialog();

    await screen.findByText("No repo AGENTS.md");
    const textarea = screen.getByRole("textbox", { name: /Project memory/i });
    fireEvent.change(textarea, { target: { value: "This content is way over sixteen bytes." } });

    expect(screen.getByText(/Memory exceeds the/i)).toBeInTheDocument();
    const updateSpy = vi.spyOn(projectsApi, "updateProjectMemory");
    const saveBtn = screen.getByRole("button", { name: "Save" });
    expect(saveBtn).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(saveBtn);
    expect(updateSpy).not.toHaveBeenCalled();
  });
});
