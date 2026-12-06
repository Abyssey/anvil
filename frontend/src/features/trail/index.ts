import { lazy } from "react";

export const LazyAgentTrailView = lazy(() =>
  import("./components/AgentTrailView").then((m) => ({ default: m.AgentTrailView })),
);
export type { AgentTrailViewProps } from "./components/AgentTrailView";
export { useTrailStore } from "./store";
export { summarizeToolTarget } from "./trace/toolSummary";
