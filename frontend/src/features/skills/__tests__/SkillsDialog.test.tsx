import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { ApiError } from "@/shared/http";
import { skillsApi } from "../api";
import { SkillsDialog } from "../components/SkillsDialog";
import { useSkillsStore } from "../store";
import type { InstalledSkill } from "../types";

const DEFAULT_SKILLS: InstalledSkill[] = [
  {
    name: "bundled-review",
    description: "Built-in code review skill",
    scope: "bundled",
    source_label: "Built-in",
    path: "/skills/bundled-review/SKILL.md",
    deletable: false,
    editable: false,
    enabled: true,
  },
  {
    name: "react-patterns",
    description: "React composition guidance",
    scope: "global",
    source_label: "global",
    path: "/skills/react-patterns/SKILL.md",
    deletable: true,
    editable: true,
    enabled: true,
    origin_source: "vercel-labs/agent-skills",
    origin_skill_id: "react-patterns",
  },
];

function seedSkillsStore() {
  const refreshSpy = vi.fn().mockResolvedValue(undefined);
  useSkillsStore.setState({
    installedSkills: DEFAULT_SKILLS,
    refreshInstalledSkills: refreshSpy,
  });
  return { refreshSpy };
}

describe("SkillsDialog", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useSkillsStore.getState().reset();
  });

  it("manages per-project toggles, inline SKILL.md edit, preview, and delete without Pin UI", async () => {
    const { refreshSpy } = seedSkillsStore();
    const detailSpy = vi.spyOn(skillsApi, "getInstalledSkillDetail").mockResolvedValue({
      name: "react-patterns",
      description: "React composition guidance",
      scope: "global",
      source_label: "global",
      path: "/skills/react-patterns/SKILL.md",
      deletable: true,
      editable: true,
      enabled: true,
      content: "---\nname: react-patterns\ndescription: React composition guidance\n---\n# React Patterns",
      files: ["SKILL.md"],
    });
    const updateSpy = vi.spyOn(skillsApi, "updateSkillContent").mockResolvedValue({
      name: "react-patterns",
      description: "Updated guidance",
      scope: "global",
      source_label: "global",
      path: "/skills/react-patterns/SKILL.md",
      deletable: true,
      editable: true,
      enabled: true,
      content: "---\nname: react-patterns\ndescription: Updated guidance\n---\n# Updated",
      files: ["SKILL.md"],
    });
    const toggleSpy = vi.spyOn(skillsApi, "setSkillEnabled").mockResolvedValue({
      project_id: "proj-1",
      disabled_skills: ["bundled-review"],
    });
    const deleteSpy = vi.spyOn(skillsApi, "deleteSkill").mockResolvedValue(undefined);

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <SkillsDialog isOpen workspacePath="/repo" projectId="proj-1" onClose={vi.fn()} />
      </Theme>,
    );

    expect(screen.getByText("bundled-review")).toBeInTheDocument();
    expect(screen.getByText("Protected")).toBeInTheDocument();
    expect(screen.getByText("react-patterns")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Pin$/i })).not.toBeInTheDocument();

    // Toggle per-project skill enable/disable Switch
    const bundledSwitch = screen.getByLabelText("Enable bundled-review");
    fireEvent.click(bundledSwitch);
    await waitFor(() => {
      expect(toggleSpy).toHaveBeenCalledWith("proj-1", "bundled-review", false);
    });

    // Preview & inline Edit
    const previewButtons = screen.getAllByRole("button", { name: "Preview" });
    fireEvent.click(previewButtons[1]);
    await screen.findByText(/# React Patterns/);
    expect(detailSpy).toHaveBeenCalledWith("global", "react-patterns", "/repo", "proj-1");
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const editor = screen.getByLabelText("SKILL.md content");
    fireEvent.change(editor, {
      target: { value: "---\nname: react-patterns\ndescription: Updated guidance\n---\n# Updated" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(
        "global",
        "react-patterns",
        "---\nname: react-patterns\ndescription: Updated guidance\n---\n# Updated",
        "/repo",
        "proj-1",
      );
      expect(screen.getByText(/# Updated/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Back to list" }));

    // Delete with confirmation
    fireEvent.click(screen.getByRole("button", { name: "Delete react-patterns" }));
    expect(deleteSpy).not.toHaveBeenCalled();
    const deleteDialog = screen.getByRole("alertdialog");
    expect(deleteDialog).toHaveTextContent(/react-patterns/);
    fireEvent.click(within(deleteDialog).getByRole("button", { name: "Delete Skill" }));

    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith("global", "react-patterns", "/repo");
      expect(refreshSpy).toHaveBeenCalled();
    });
  });

  it("uploads offline SKILL.md/.zip package and handles overwrite confirmation on 409 SKILL_EXISTS", async () => {
    const { refreshSpy } = seedSkillsStore();
    const uploadSpy = vi
      .spyOn(skillsApi, "uploadSkill")
      .mockRejectedValueOnce(
        new ApiError(409, "SKILL_EXISTS", "Already installed", {
          name: "modern-web-guidance",
          scope: "global",
        }),
      )
      .mockResolvedValueOnce({
        name: "modern-web-guidance",
        description: "Modern web APIs",
        scope: "global",
        source_label: "global",
        path: "/skills/modern-web-guidance/SKILL.md",
        deletable: true,
        editable: true,
        enabled: true,
      });

    const { container } = render(
      <Theme theme={themes[defaultThemeSlug]}>
        <SkillsDialog isOpen workspacePath="/repo" projectId="proj-1" onClose={vi.fn()} />
      </Theme>,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Upload" }));

    const file = new File(["---\nname: modern-web-guidance\ndescription: Modern web\n---\n"], "SKILL.md", {
      type: "text/markdown",
    });
    const fileInput = container.querySelector('input[type="file"]');
    expect(fileInput).not.toBeNull();
    fireEvent.change(fileInput as HTMLInputElement, { target: { files: [file] } });

    fireEvent.click(screen.getByRole("button", { name: "Upload & Install" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(/Overwrite skill "modern-web-guidance"\?/i);
    fireEvent.click(within(dialog).getByRole("button", { name: "Overwrite" }));

    await waitFor(() => {
      expect(uploadSpy).toHaveBeenNthCalledWith(1, expect.objectContaining({ overwrite: false }));
      expect(uploadSpy).toHaveBeenNthCalledWith(2, expect.objectContaining({ overwrite: true }));
      expect(refreshSpy).toHaveBeenCalled();
    });
    await screen.findByText(/Uploaded "modern-web-guidance" into global scope\./i);
  });

  it("browses skills.sh catalog, searches, previews, and installs into chosen scope", async () => {
    const { refreshSpy } = seedSkillsStore();
    const browseSpy = vi.spyOn(skillsApi, "browseSkillsCatalog").mockResolvedValue({
      tab: "all-time",
      page: 0,
      total: 2,
      has_more: false,
      skills: [
        {
          id: "vercel-labs/agent-skills/react-patterns",
          source: "vercel-labs/agent-skills",
          skill_id: "react-patterns",
          name: "react-patterns",
          installs: 5400,
          is_official: true,
          weekly_installs: [],
        },
        {
          id: "acme/skills/tdd-guide",
          source: "acme/skills",
          skill_id: "tdd-guide",
          name: "tdd-guide",
          installs: 1200,
          is_official: false,
          weekly_installs: [],
        },
      ],
    });
    const searchSpy = vi.spyOn(skillsApi, "searchSkillsCatalog").mockResolvedValue([
      {
        id: "acme/skills/tdd-guide",
        source: "acme/skills",
        skill_id: "tdd-guide",
        name: "tdd-guide",
        installs: 1200,
        is_official: false,
        weekly_installs: [],
      },
    ]);
    const previewRemoteSpy = vi.spyOn(skillsApi, "previewRemoteSkill").mockResolvedValue({
      source: "acme/skills",
      skill_id: "tdd-guide",
      name: "tdd-guide",
      description: "Test-driven development",
      content: "# TDD Guide\nWrite failing test first.",
      files: ["SKILL.md"],
    });
    const installSpy = vi.spyOn(skillsApi, "installSkill").mockResolvedValue({
      name: "tdd-guide",
      description: "Test-driven development",
      scope: "workspace",
      source_label: ".agents/skills",
      path: "/skills/tdd-guide/SKILL.md",
      deletable: true,
      editable: true,
      enabled: true,
    });

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <SkillsDialog isOpen workspacePath="/repo" projectId="proj-1" onClose={vi.fn()} />
      </Theme>,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Discover (skills.sh)" }));

    await screen.findByText("tdd-guide");
    expect(browseSpy).toHaveBeenCalledWith("all-time", 0, "/repo");
    expect(screen.getByText("Installed")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "This Project" }));

    const searchInput = screen.getByPlaceholderText(/Search skills\.sh/i);
    fireEvent.change(searchInput, { target: { value: "tdd" } });

    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalledWith("tdd", 20, "/repo");
    });

    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText(/Write failing test first\./);
    expect(previewRemoteSpy).toHaveBeenCalledWith("acme/skills", "tdd-guide");

    fireEvent.click(screen.getByRole("button", { name: "Install" }));

    await waitFor(() => {
      expect(installSpy).toHaveBeenCalledWith({
        source: "acme/skills",
        skill_id: "tdd-guide",
        scope: "workspace",
        workspace_path: "/repo",
      });
      expect(refreshSpy).toHaveBeenCalled();
    });
  });

  it("does not re-fetch installed skills when props rerender while open", async () => {
    const { refreshSpy } = seedSkillsStore();
    const { rerender } = render(
      <Theme theme={themes[defaultThemeSlug]}>
        <SkillsDialog isOpen workspacePath="/repo" projectId="proj-1" onClose={vi.fn()} />
      </Theme>,
    );

    await waitFor(() => {
      expect(refreshSpy).toHaveBeenCalledTimes(1);
    });

    useSkillsStore.setState({ installedSkills: [...DEFAULT_SKILLS] });
    rerender(
      <Theme theme={themes[defaultThemeSlug]}>
        <SkillsDialog isOpen workspacePath="/repo" projectId="proj-1" onClose={vi.fn()} />
      </Theme>,
    );

    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });

  it("closes cleanly via both footer Done and header Close buttons and exposes active tabpanel", async () => {
    seedSkillsStore();
    vi.spyOn(skillsApi, "browseSkillsCatalog").mockResolvedValue({
      tab: "all-time",
      page: 0,
      total: 0,
      has_more: false,
      skills: [],
    });
    const onClose = vi.fn();

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <SkillsDialog isOpen workspacePath="/repo" projectId="proj-1" onClose={onClose} />
      </Theme>,
    );

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("tabpanel")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("tab", { name: "Discover (skills.sh)" }));
    await waitFor(() => expect(within(dialog).getByRole("tabpanel")).toBeInTheDocument());

    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("inspects a GitHub URL, lets the user pick skills, previews, and batch installs without skills.sh", async () => {
    const { refreshSpy } = seedSkillsStore();
    const inspectSpy = vi.spyOn(skillsApi, "inspectGitHubSkills").mockResolvedValue({
      source: "acme/agent-skills",
      ref: "main",
      subpath: "skills",
      repo_url: "https://github.com/acme/agent-skills/tree/main/skills",
      skills: [
        {
          skill_id: "alpha-skill",
          name: "alpha-skill",
          description: "Alpha helper",
          path: "skills/alpha-skill",
          file_count: 2,
          content: "---\nname: alpha-skill\ndescription: Alpha helper\n---\n# Alpha Skill",
        },
        {
          skill_id: "beta-skill",
          name: "beta-skill",
          description: "Beta helper",
          path: "skills/beta-skill",
          file_count: 1,
          content: "---\nname: beta-skill\ndescription: Beta helper\n---\n# Beta Skill",
        },
      ],
    });
    const installGhSpy = vi.spyOn(skillsApi, "installGitHubSkills").mockResolvedValue({
      source: "acme/agent-skills",
      ref: "main",
      installed: [
        {
          name: "alpha-skill",
          description: "Alpha helper",
          scope: "global",
          source_label: "global",
          path: "/skills/alpha-skill/SKILL.md",
          deletable: true,
          editable: true,
          enabled: true,
          origin_url: "https://github.com/acme/agent-skills/tree/main/skills/alpha-skill",
        },
      ],
    });

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <SkillsDialog isOpen workspacePath="/repo" projectId="proj-1" onClose={vi.fn()} />
      </Theme>,
    );

    fireEvent.click(screen.getByRole("tab", { name: "GitHub URL" }));
    const urlInput = screen.getByLabelText("GitHub URL");
    fireEvent.change(urlInput, {
      target: { value: "https://github.com/acme/agent-skills/tree/main/skills" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Inspect" }));

    await waitFor(() =>
      expect(inspectSpy).toHaveBeenCalledWith(
        "https://github.com/acme/agent-skills/tree/main/skills",
      ),
    );
    expect(await screen.findByText("alpha-skill")).toBeInTheDocument();
    expect(screen.getByText("beta-skill")).toBeInTheDocument();

    // Uncheck beta-skill so only alpha-skill is installed
    fireEvent.click(screen.getByLabelText("beta-skill"));
    fireEvent.click(screen.getByRole("button", { name: 'Install "alpha-skill"' }));

    await waitFor(() =>
      expect(installGhSpy).toHaveBeenCalledWith({
        url: "https://github.com/acme/agent-skills/tree/main/skills",
        skill_ids: ["alpha-skill"],
        scope: "global",
        workspace_path: null,
        overwrite: true,
      }),
    );
    expect(refreshSpy).toHaveBeenCalled();
    expect(
      await screen.findByText(/Installed "alpha-skill" from acme\/agent-skills into global scope\./i),
    ).toBeInTheDocument();
  });
});
