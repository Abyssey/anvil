import { lazy } from "react";

export const LazySkillsDialog = lazy(() =>
  import("./components/SkillsDialog").then((m) => ({ default: m.SkillsDialog })),
);
export type { SkillsDialogProps } from "./components/SkillsDialog";
export const LazySkillsSettingsPane = lazy(() =>
  import("./components/SkillsSettingsPane").then((m) => ({ default: m.SkillsSettingsPane })),
);
export type { SkillsSettingsPaneProps } from "./components/SkillsSettingsPane";
export { useSkillsStore } from "./store";
