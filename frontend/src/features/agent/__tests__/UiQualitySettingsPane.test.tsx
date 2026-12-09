import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { UiQualitySettingsPane } from "../components/UiQualitySettingsPane";
import { uiQualityApi } from "../uiQualityApi";
import { useUiQualityStore } from "../uiQualityStore";
import type { UiQualityState } from "../uiQualityTypes";

const HEALTHY_STATE: UiQualityState = {
  project_id: "proj-1",
  mode: "off",
  auto_fix: true,
  max_fix_rounds: 2,
  sidecar_available: true,
  oxlint_available: true,
  stylelint_available: true,
  systomic_version: "0.4.0",
  target_has_custom_config: true,
  setup_hint: null,
};

function renderPane(props?: Partial<React.ComponentProps<typeof UiQualitySettingsPane>>) {
  return render(
    <Theme theme={themes[defaultThemeSlug]}>
      <UiQualitySettingsPane
        isActive
        workspacePath="/repo"
        projectId="proj-1"
        {...props}
      />
    </Theme>,
  );
}

describe("UiQualitySettingsPane", () => {
  beforeEach(() => {
    useUiQualityStore.getState().reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useUiQualityStore.getState().reset();
  });

  it("renders sidecar readiness, switches Off -> Balanced -> Strict preserving custom badge, and toggles auto-fix", async () => {
    const getSpy = vi.spyOn(uiQualityApi, "getState").mockResolvedValue(HEALTHY_STATE);
    const updateSpy = vi
      .spyOn(uiQualityApi, "updateState")
      .mockImplementation(async (req) => ({
        ...HEALTHY_STATE,
        mode: req.mode,
        auto_fix: req.auto_fix,
        target_has_custom_config: false,
      }));

    renderPane();

    expect(await screen.findByText("Systomic v0.4.0 ready")).toBeInTheDocument();
    expect(getSpy).toHaveBeenCalledWith("proj-1", "/repo");
    expect(screen.getByText("Repo config detected")).toBeInTheDocument();
    expect(screen.getByText(/Disabled\. Agent edits/i)).toBeInTheDocument();

    const autoFixSwitch = screen.getByLabelText(/Auto-fix safe violations/i);
    expect(autoFixSwitch).toHaveAttribute("aria-disabled", "true");

    // Switch Off -> Balanced
    fireEvent.click(screen.getByRole("radio", { name: "Balanced" }));
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith({
        project_id: "proj-1",
        mode: "balanced",
        auto_fix: true,
      }),
    );
    expect(await screen.findByText(/Balanced \(19 rules\)/i)).toBeInTheDocument();
    expect(screen.getByText("Repo config detected")).toBeInTheDocument();
    expect(screen.getByLabelText(/Auto-fix safe violations/i)).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );

    // Switch Balanced -> Strict
    fireEvent.click(screen.getByRole("radio", { name: "Strict" }));
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith({
        project_id: "proj-1",
        mode: "strict",
        auto_fix: true,
      }),
    );
    expect(await screen.findByText(/Strict \(all 25 rules\)/i)).toBeInTheDocument();

    // Toggle Auto-fix off while Strict is active
    fireEvent.click(screen.getByLabelText(/Auto-fix safe violations/i));
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith({
        project_id: "proj-1",
        mode: "strict",
        auto_fix: false,
      }),
    );
  });

  it("shows warning banner with setup hint when sidecar is missing", async () => {
    vi.spyOn(uiQualityApi, "getState").mockResolvedValue({
      ...HEALTHY_STATE,
      sidecar_available: false,
      oxlint_available: false,
      stylelint_available: false,
      systomic_version: null,
      target_has_custom_config: false,
      setup_hint: "cd tools/ui-lint && npm install",
    });

    renderPane();

    expect(await screen.findByText("Sidecar missing")).toBeInTheDocument();
    expect(
      screen.getByText(/Isolated Systomic sidecar is not installed\./i),
    ).toBeInTheDocument();
    expect(screen.getByText(/cd tools\/ui-lint && npm install/i)).toBeInTheDocument();
  });
});
