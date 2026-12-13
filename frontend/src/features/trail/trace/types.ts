import type {
  ModelStepMetric,
  PendingInterrupt,
  ToolCallRecord,
  VerificationStamp,
} from "@/features/sessions";

export type WaterfallFilter = "all" | "tools" | "subagents" | "errors";
export type WaterfallSpanKind = "reasoning" | "subagent" | "tool" | "guardrail" | "interrupt";
export type WaterfallSpanStatus = "running" | "success" | "warning" | "error" | "pending";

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
      interruptKind: PendingInterrupt["kind"];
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

export interface WaterfallSpanNode {
  id: string;
  turnIndex: number;
  kind: WaterfallSpanKind;
  label: string;
  target: string;
  status: WaterfallSpanStatus;
  durationMs: number | null;
  sharePct: number;
  isBottleneck: boolean;
  inputTokens?: number;
  outputTokens?: number;
  filePath?: string;
  editable?: boolean;
  inspect: TrailInspectPayload;
  children?: WaterfallSpanNode[];
}

export interface WaterfallTurnModel {
  turnIndex: number;
  assistantMessageId: string;
  isStreaming: boolean;
  userPrompt: string;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  verificationStamp: VerificationStamp | null;
  spans: WaterfallSpanNode[];
  errorCount: number;
  guardrailCount: number;
}

export interface TrailRunTelemetry {
  headline: string;
  statusLabel: string;
  statusVariant: "accent" | "warning" | "error" | "success" | "neutral";
  totalDurationMs: number;
  bottleneckSpan: WaterfallSpanNode | null;
  inputTokens: number;
  outputTokens: number;
  contextPct: number;
  issueCount: number;
  subagentCount: number;
}
