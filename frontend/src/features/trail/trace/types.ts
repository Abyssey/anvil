import type {
  ModelStepMetric,
  ToolCallRecord,
  VerificationStamp,
} from "@/features/sessions";

export interface TrailCameraState {
  zoom: number;
  panX: number;
  panY: number;
  userAdjusted: boolean;
  autoFollow: boolean;
}

export type TrailStatus = "pending" | "active" | "done" | "blocked";
export type TrailEdgeKind = "need" | "active" | "done" | "blocked" | "link";

export interface TrailKeyValue {
  label: string;
  value: string;
  code?: boolean;
}

export interface TrailCalledToolSummary {
  id: string;
  name: string;
  target: string;
  status: string;
  durationMs?: number | null;
  inspect?: TrailInspectPayload;
}

export type TrailInspectPayload =
  | {
      kind: "prompt";
      turnIndex?: number;
      mode: string;
      userPrompt: string;
      checkpointId?: string | null;
    }
  | {
      kind: "reasoning";
      turnIndex: number;
      stepIndex?: number;
      stepTitle?: string;
      thinking: string;
      assistantContent: string;
      userPrompt: string;
      inputTokens: number;
      outputTokens: number;
      durationMs: number;
      toolNames: string[];
      calledTools?: TrailCalledToolSummary[];
      subagent?: string | null;
      isStreaming?: boolean;
    }
  | {
      kind: "subagent";
      turnIndex: number;
      subagentType: string;
      description: string;
      promptText?: string;
      argsJson: string;
      output: string;
      status: string;
      durationMs?: number | null;
      childCalls: Array<{
        id: string;
        name: string;
        status: string;
        target: string;
        argsJson: string;
        output: string;
        durationMs?: number | null;
      }>;
    }
  | {
      kind: "guardrail";
      turnIndex: number;
      guardrailKind: string;
      toolName: string;
      reason: string;
      command?: string;
      inputItems?: TrailKeyValue[];
      argsJson: string;
      fullOutput: string;
      durationMs?: number | null;
    }
  | {
      kind: "tool";
      turnIndex?: number;
      toolName: string;
      status: string;
      targetSummary: string;
      command?: string;
      inputItems?: TrailKeyValue[];
      diffPreview?: string;
      writtenContent?: string;
      outputLanguage?: string;
      argsJson: string;
      output: string;
      durationMs?: number | null;
      subagent?: string | null;
      filePath?: string;
      editable?: boolean;
    }
  | {
      kind: "interrupt";
      turnIndex: number;
      interruptKind: "plan_review" | "shell_approval" | "mcp_tool_approval" | "user_question";
      title: string;
      summary: string;
      command?: string | null;
      questions?: string[];
    }
  | {
      kind: "stream_error";
      errorMessage: string;
      mode: string;
      userPrompt: string;
    };

export interface TrailRecentFile {
  file: string;
  count: number;
  editable: boolean;
}

export interface TrailTaskItem {
  id: string;
  parent: string;
  title: string;
  detail?: string;
  badge?: string;
  durationLabel?: string;
  status: TrailStatus;
  filePath?: string;
  editable?: boolean;
  inspect?: TrailInspectPayload;
}

export interface TrailComponentNode {
  id: string;
  band?: number;
  col: number;
  title: string;
  meta: string;
  status: TrailStatus;
  activeWord?: string;
  progressPct: number;
  hasBar: boolean;
  needs: string[];
  links?: string[];
  recentFiles: TrailRecentFile[];
  footerHint?: string;
  inspect?: TrailInspectPayload;
}

export interface TrailRunHud {
  isLive: boolean;
  isAwaitingApproval?: boolean;
  mode: string;
  stepLabel: string;
  durationLabel: string;
  headline: string;
  activeNodeId?: string | null;
  activeToolName?: string;
  activeToolTarget?: string;
  tokenLabel?: string;
}

export interface TrailBoard {
  project: string;
  branch: string;
  components: TrailComponentNode[];
  tasks: TrailTaskItem[];
  hud: TrailRunHud;
  activeNodeId: string | null;
}

export interface TrailUiState {
  openNodes: ReadonlySet<string>;
  closedNodes: ReadonlySet<string>;
  unfoldAll: boolean;
  selectedTaskId?: string | null;
  selectedNodeId?: string | null;
}

export interface TrailNodePosition {
  x: number;
  y: number;
  w: number;
  h: number;
  nodeW: number;
  nodeH: number;
  nodeX: number;
  nodeY: number;
  detailW: number;
  detailH: number;
}

export interface TrailCubicCurve {
  x1: number;
  y1: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  x2: number;
  y2: number;
}

export interface TrailEdge {
  id: string;
  from: string;
  to: string;
  kind: TrailEdgeKind;
  arrow: boolean;
  curve: TrailCubicCurve;
}

export interface TrailBoardLayout {
  phases: TrailComponentNode[];
  byId: Record<string, TrailComponentNode>;
  pos: Record<string, TrailNodePosition>;
  width: number;
  height: number;
}

export interface LiveStreamingTraceDraft {
  thinking: string;
  content: string;
  tool_calls: ToolCallRecord[];
  steps?: ModelStepMetric[];
  startedAtMs?: number | null;
}

export type GuardrailKind =
  | "LanguageGuard"
  | "ShellGuard"
  | "PlanGate"
  | "ReadOnlyGate"
  | "ThreeStrike"
  | "ToolError";

export interface GuardrailIntervention {
  kind: GuardrailKind;
  toolName: string;
  reason: string;
  toolCallId: string;
  command?: string;
  args: Record<string, unknown>;
  fullOutput: string;
  durationMs?: number | null;
}

export interface NestedToolCallNode {
  record: ToolCallRecord;
  targetSummary: string;
  children: ToolCallRecord[];
}

export interface FileTouchActivity {
  path: string;
  module: string;
  reads: number;
  searches: number;
  edits: number;
  blocks: number;
  isActiveNow: boolean;
}

export interface ModuleActivityCluster {
  module: string;
  reads: number;
  searches: number;
  edits: number;
  blocks: number;
  isActiveNow: boolean;
  files: FileTouchActivity[];
}

export interface TurnTraceItem {
  turnIndex: number;
  assistantMessageId: string;
  isStreaming: boolean;
  userPrompt: string;
  thinking: string;
  assistantContent: string;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  steps: ModelStepMetric[];
  rootTools: NestedToolCallNode[];
  guardrails: GuardrailIntervention[];
  subagentTypes: string[];
  changedFiles: string[];
  verificationStamp: VerificationStamp | null;
  checkpointId: string | null;
}

export interface SessionTraceTotals {
  turnCount: number;
  modelSteps: number;
  totalDurationMs: number;
  inputTokens: number;
  outputTokens: number;
  toolCalls: number;
  subagentRuns: number;
  filesRead: number;
  filesEdited: number;
  guardrailBlocks: number;
}

export interface SessionTraceSummary {
  isStreaming: boolean;
  totals: SessionTraceTotals;
  modules: ModuleActivityCluster[];
  turns: TurnTraceItem[];
}

export interface AgentTrailBoardOptions {
  hasStreamingContent?: boolean;
  streamError?: string | null;
  nowMs?: number;
}
