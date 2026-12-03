import { inferCodeLanguage } from "@/shared/codeLanguage";
import type { ModelStepMetric, RunMode, ToolCallRecord } from "@/features/sessions";
import { scrubArgsJson, scrubTraceText } from "./scrub";
import {
  buildEditToolDiffPreview,
  classifyGuardrail,
  extractToolInputItems,
  MUTATING_TOOLS,
  normalizeWorkspaceRelPath,
  summarizeToolTarget,
} from "./toolSummary";
import type {
  GuardrailIntervention,
  NestedToolCallNode,
  SessionTraceSummary,
  TrailCalledToolSummary,
  TrailInspectPayload,
  TurnTraceItem,
} from "./types";

export function toToolInspectPayload(
  tc: ToolCallRecord,
  workspacePath: string,
  turnIndex?: number,
): Extract<TrailInspectPayload, { kind: "tool" }> {
  const args = tc.args ?? {};
  const rawFp = typeof args.file_path === "string" ? args.file_path : "";
  const normFp = rawFp ? normalizeWorkspaceRelPath(rawFp, workspacePath) || rawFp : "";
  const isWorkspaceEdit = MUTATING_TOOLS.has(tc.name) && Boolean(normFp) && !normFp.startsWith("/artifacts") && tc.status === "success";
  const oldStr = typeof args.old_string === "string" ? args.old_string : null;
  const newStr = typeof args.new_string === "string" ? args.new_string : null;
  const diffPreview = tc.name === "edit_file" && normFp && oldStr !== null && newStr !== null
    ? buildEditToolDiffPreview(normFp, oldStr, newStr)
    : undefined;
  const writtenContent = tc.name === "write_file" && typeof args.content === "string" ? scrubTraceText(args.content) : undefined;
  const outputLanguage = (tc.name === "read_file" || tc.name === "write_file") && normFp
    ? inferCodeLanguage(normFp)
    : tc.name === "execute" ? "bash" : "plaintext";

  return {
    kind: "tool", turnIndex, toolName: tc.name, status: tc.status, targetSummary: summarizeToolTarget(tc, workspacePath),
    command: typeof args.command === "string" ? scrubTraceText(args.command) : undefined,
    inputItems: extractToolInputItems(tc, workspacePath), diffPreview, writtenContent, outputLanguage,
    argsJson: scrubArgsJson(args), output: scrubTraceText(tc.output || ""), durationMs: tc.duration_ms ?? null, subagent: tc.subagent ?? null,
    ...(normFp ? { filePath: normFp, editable: isWorkspaceEdit } : {}),
  };
}

export function toGuardrailInspectPayload(
  g: GuardrailIntervention,
  turnIndex: number,
  workspacePath = "",
): Extract<TrailInspectPayload, { kind: "guardrail" }> {
  const fakeRecord: ToolCallRecord = {
    id: g.toolCallId, name: g.toolName, args: g.args, output: g.fullOutput, status: "error", duration_ms: g.durationMs,
  };
  return {
    kind: "guardrail", turnIndex, guardrailKind: g.kind, toolName: g.toolName, reason: g.reason,
    command: g.command, inputItems: extractToolInputItems(fakeRecord, workspacePath),
    argsJson: scrubArgsJson(g.args), fullOutput: g.fullOutput, durationMs: g.durationMs ?? null,
  };
}

export function toSubagentInspectPayload(
  rt: NestedToolCallNode,
  turnIndex: number,
  workspacePath: string,
  fallbackType?: string,
): Extract<TrailInspectPayload, { kind: "subagent" }> {
  const rawType = typeof rt.record.args?.subagent_type === "string" ? rt.record.args.subagent_type.trim() : "";
  const rawDesc = typeof rt.record.args?.description === "string" && rt.record.args.description.trim()
    ? rt.record.args.description.trim()
    : rt.targetSummary;
  const rawPrompt = typeof rt.record.args?.prompt === "string" && rt.record.args.prompt.trim()
    ? scrubTraceText(rt.record.args.prompt.trim())
    : undefined;
  return {
    kind: "subagent", turnIndex, subagentType: fallbackType || rawType || "subagent",
    description: scrubTraceText(rawDesc), promptText: rawPrompt, argsJson: scrubArgsJson(rt.record.args),
    output: scrubTraceText(rt.record.output || ""), status: rt.record.status, durationMs: rt.record.duration_ms ?? null,
    childCalls: rt.children.map((c) => ({
      id: c.id, name: c.name, status: c.status, target: summarizeToolTarget(c, workspacePath),
      argsJson: scrubArgsJson(c.args), output: scrubTraceText(c.output || ""), durationMs: c.duration_ms ?? null,
    })),
  };
}

export function toReasoningInspectPayload(
  turn: TurnTraceItem,
  step?: ModelStepMetric,
  stepTools: readonly NestedToolCallNode[] = [],
  workspacePath = "",
  stepTitle?: string,
): Extract<TrailInspectPayload, { kind: "reasoning" }> {
  const stepThk = step?.thinking ? scrubTraceText(step.thinking) : turn.thinking;
  const calledTools: TrailCalledToolSummary[] = stepTools.map((rt) => ({
    id: rt.record.id, name: rt.record.name, target: rt.targetSummary, status: rt.record.status,
    durationMs: rt.record.duration_ms ?? null,
    inspect: rt.record.name === "task"
      ? toSubagentInspectPayload(rt, turn.turnIndex, workspacePath)
      : classifyGuardrail(rt.record)
        ? toGuardrailInspectPayload(classifyGuardrail(rt.record) as GuardrailIntervention, turn.turnIndex, workspacePath)
        : toToolInspectPayload(rt.record, workspacePath, turn.turnIndex),
  }));
  return {
    kind: "reasoning", turnIndex: turn.turnIndex,
    ...(step ? { stepIndex: step.step_index, subagent: step.subagent ?? null } : {}),
    stepTitle, thinking: stepThk, assistantContent: turn.assistantContent, userPrompt: turn.userPrompt,
    inputTokens: step ? step.input_tokens : turn.inputTokens,
    outputTokens: step ? step.output_tokens : turn.outputTokens,
    durationMs: step ? step.duration_ms : turn.durationMs,
    toolNames: step ? [...step.tool_names] : stepTools.map((t) => t.record.name),
    calledTools, isStreaming: turn.isStreaming,
  };
}

export function collectTrailIssues(
  summary: SessionTraceSummary,
  streamError: string | null | undefined,
  mode: RunMode,
  workspacePath = "",
): TrailInspectPayload[] {
  const issues: TrailInspectPayload[] = [];
  const latestTurn = summary.turns[summary.turns.length - 1] ?? null;
  if (streamError?.trim()) {
    issues.push({
      kind: "stream_error", errorMessage: scrubTraceText(streamError.trim()),
      mode: mode.toUpperCase(), userPrompt: latestTurn?.userPrompt ?? "",
    });
  }
  const seen = new Set<string>();
  for (const turn of summary.turns) {
    for (const g of turn.guardrails) {
      issues.push(toGuardrailInspectPayload(g, turn.turnIndex, workspacePath));
      if (g.toolCallId) seen.add(g.toolCallId);
    }
    for (const rt of turn.rootTools) {
      for (const tc of [rt.record, ...rt.children]) {
        if ((tc.status === "error" || tc.status === "cancelled") && !seen.has(tc.id)) {
          issues.push(toToolInspectPayload(tc, workspacePath, turn.turnIndex));
          seen.add(tc.id);
        }
      }
    }
  }
  return issues;
}
