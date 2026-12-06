import { lazy } from "react";

export const LazySkillsDialog = lazy(() =>
  import("./components/SkillsDialog").then((m) => ({ default: m.SkillsDialog })),
);
export type { SkillsDialogProps } from "./components/SkillsDialog";
export { useSkillsStore } from "./store";
