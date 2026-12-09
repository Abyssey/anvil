import { lazy } from "react";

export const LazySkillsSettingsPane = lazy(() =>
  import("./components/SkillsSettingsPane").then((m) => ({ default: m.SkillsSettingsPane })),
);
export type { SkillsSettingsPaneProps } from "./components/SkillsSettingsPane";
export { useSkillsStore } from "./store";
