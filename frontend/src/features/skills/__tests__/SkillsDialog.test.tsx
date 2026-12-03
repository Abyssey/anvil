import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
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
    path: "/bundled/bundled-review",
    deletable: false,
  },
  {
    name: "react-patterns",
    description: "React composition guidance",
    scope: "global",
    source_label: "Global",
    path: "/global/react-patterns",
    deletable: true,
    origin_source: "vercel-labs/agent-skills",
    origin_skill_id: "react-patterns",
  },
];

function seedSkillsStore() {
  const refreshSpy = vi.fn().mockResolvedValue(undefined);
  const pinSpy = vi.fn();
  useSkillsStore.setState({
    installedSkills: DEFAULT_SKILLS,
    pinnedSkills: [],
    refreshInstalledSkills: refreshSpy,
    pinSkill: pinSpy,
  });
  return { refreshSpy, pinSpy };
}

describe("SkillsDialog", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useSkillsStore.getState().reset();
  });

  it("renders installed skills with bundled protection, supports preview, pin, and confirmed delete", async () => {
    const { refreshSpy, pinSpy } = seedSkillsStore();
    const detailSpy = vi.spyOn(skillsApi, "getInstalledSkillDetail").mockResolvedValue({
      name: "react-patterns",
      description: "React composition guidance",
      scope: "global",
      source_label: "Global",
      path: "/global/react-patterns",
      deletable: true,
      content: "---\nname: react-patterns\n---\n# React Patterns",
      files: ["SKILL.md"],
    });
    const deleteSpy = vi.spyOn(skillsApi, "deleteSkill").mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <SkillsDialog isOpen workspacePath="/repo" onClose={onClose} />
      </Theme>,
    );

    expect(screen.getByText("bundled-review")).toBeInTheDocument();
    expect(screen.getByText("Protected")).toBeInTheDocument();
    expect(screen.getByText("react-patterns")).toBeInTheDocument();

    const deleteButtons = screen.getAllByRole("button", { name: "Delete" });
    expect(deleteButtons).toHaveLength(1);

    const previewButtons = screen.getAllByRole("button", { name: "Preview" });
    fireEvent.click(previewButtons[1]);
    await screen.findByText(/# React Patterns/);
    expect(detailSpy).toHaveBeenCalledWith("global", "react-patterns", "/repo");
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Back to list" }));

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(deleteSpy).not.toHaveBeenCalled();
    const deleteDialog = screen.getByRole("alertdialog");
    expect(deleteDialog).toHaveTextContent(/react-patterns/);
    fireEvent.click(within(deleteDialog).getByRole("button", { name: "Delete Skill" }));

    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith("global", "react-patterns", "/repo");
      expect(refreshSpy).toHaveBeenCalled();
    });

    const pinButtons = screen.getAllByRole("button", { name: "Pin" });
    fireEvent.click(pinButtons[0]);
    expect(pinSpy).toHaveBeenCalledWith("bundled-review");
    expect(onClose).toHaveBeenCalled();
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
      source_label: "Workspace",
      path: "/repo/.agents/skills/tdd-guide",
      deletable: true,
    });

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <SkillsDialog isOpen workspacePath="/repo" onClose={vi.fn()} />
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
        <SkillsDialog isOpen workspacePath="/repo" onClose={vi.fn()} />
      </Theme>,
    );

    await waitFor(() => {
      expect(refreshSpy).toHaveBeenCalledTimes(1);
    });

    useSkillsStore.setState({ installedSkills: [...DEFAULT_SKILLS] });
    rerender(
      <Theme theme={themes[defaultThemeSlug]}>
        <SkillsDialog isOpen workspacePath="/repo" onClose={vi.fn()} />
      </Theme>,
    );

    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });
});
