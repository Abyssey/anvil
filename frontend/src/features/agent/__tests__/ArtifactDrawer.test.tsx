import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { ArtifactDrawer } from "../components/ArtifactDrawer";
import { useArtifactsStore } from "../artifactsStore";

describe("ArtifactDrawer plan version selector", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useArtifactsStore.getState().reset();
  });

  it("switches between Latest plan and archived versions v1..vN", async () => {
    useArtifactsStore.setState({
      activeArtifactTab: "implementation_plan",
      artifacts: {
        artifacts: [
          {
            kind: "implementation_plan",
            title: "Implementation Plan",
            content: "# Latest Plan v2\nFinal architecture steps.",
            updated_at: "2026-12-05T12:05:00Z",
          },
        ],
        walkthrough_plan: null,
        plan_versions: [
          {
            version: 1,
            content: "# Archived Plan v1\nInitial draft steps.",
            created_at: "2026-12-05T12:00:00Z",
          },
        ],
      },
    });

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <ArtifactDrawer
          activeSessionId="sess-1"
          isStreaming={false}
          isPlanReviewPending={false}
          onResumePlanReview={vi.fn()}
          onSaveArtifactToWorkspace={vi.fn().mockResolvedValue("/repo/docs/PLAN.md")}
          onJumpToDiffHunk={vi.fn().mockResolvedValue(undefined)}
        />
      </Theme>,
    );

    expect(screen.getByText(/Final architecture steps\./)).toBeInTheDocument();
    const versionTrigger = screen.getByRole("combobox", { name: "Plan version" });
    expect(versionTrigger).toHaveTextContent(/Latest \(v2\)/);

    fireEvent.click(versionTrigger);
    const v1Option = await screen.findByRole("option", { name: "v1" });
    fireEvent.click(v1Option);

    expect(await screen.findByText(/Initial draft steps\./)).toBeInTheDocument();
    expect(screen.getByText(/Archived plan version v1/i)).toBeInTheDocument();
  });

  it("syncs default save path per artifact tab until customized by the user", async () => {
    useArtifactsStore.setState({
      activeArtifactTab: "implementation_plan",
      artifacts: {
        artifacts: [
          {
            kind: "implementation_plan",
            title: "Plan",
            content: "# Plan",
            updated_at: "2026-12-09T00:00:00Z",
          },
          {
            kind: "task",
            title: "Tasks",
            content: "- [x] Done",
            updated_at: "2026-12-09T00:00:00Z",
          },
          {
            kind: "walkthrough",
            title: "Walkthrough",
            content: "# Summary",
            updated_at: "2026-12-09T00:00:00Z",
          },
        ],
        walkthrough_plan: null,
        plan_versions: [],
      },
    });

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <ArtifactDrawer
          activeSessionId="sess-paths"
          isStreaming={false}
          isPlanReviewPending={false}
          onResumePlanReview={vi.fn()}
          onSaveArtifactToWorkspace={vi.fn().mockResolvedValue("/repo/docs/PLAN.md")}
          onJumpToDiffHunk={vi.fn().mockResolvedValue(undefined)}
        />
      </Theme>,
    );

    fireEvent.click(screen.getByText("Save to Workspace"));
    const pathInput = screen.getByLabelText("Target workspace path");
    expect(pathInput).toHaveValue("docs/PLAN.md");

    fireEvent.click(screen.getByRole("tab", { name: "Tasks" }));
    expect(pathInput).toHaveValue("docs/TASKS.md");

    fireEvent.click(screen.getByRole("tab", { name: "Walkthrough" }));
    expect(pathInput).toHaveValue("docs/WALKTHROUGH.md");

    // Once edited manually, switching tabs preserves user's custom path
    fireEvent.change(pathInput, { target: { value: "docs/CUSTOM.md" } });
    fireEvent.click(screen.getByRole("tab", { name: "Plan" }));
    expect(pathInput).toHaveValue("docs/CUSTOM.md");
  });
});
