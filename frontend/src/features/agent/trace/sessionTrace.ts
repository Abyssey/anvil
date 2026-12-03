import type { ChatMessage, ModelStepMetric, ToolCallRecord, VerificationStamp } from "@/features/sessions";
import { scrubTraceText } from "./scrub";
import { classifyGuardrail, classifyModulePath, MUTATING_TOOLS, normalizeWorkspaceRelPath, summarizeToolTarget } from "./toolSummary";
import type { FileTouchActivity, GuardrailIntervention, LiveStreamingTraceDraft, ModuleActivityCluster, SessionTraceSummary, TurnTraceItem } from "./types";

function recordFileTouch(
  fileMap: Map<string, FileTouchActivity>,
  rawPath: string,
  workspacePath: string,
  kind: "reads" | "searches" | "edits" | "blocks",
  isActiveNow: boolean,
): void {
  const norm = normalizeWorkspaceRelPath(rawPath, workspacePath);
  if (!norm || norm === ".") return;
  let entry = fileMap.get(norm);
  if (!entry) {
    entry = { path: norm, module: classifyModulePath(norm), reads: 0, searches: 0, edits: 0, blocks: 0, isActiveNow: false };
    fileMap.set(norm, entry);
  }
  entry[kind] += 1;
  if (isActiveNow) entry.isActiveNow = true;
}

function recordToolFileActivity(fileMap: Map<string, FileTouchActivity>, tc: ToolCallRecord, workspacePath: string): void {
  const args = tc.args ?? {};
  const running = tc.status === "running", err = tc.status === "error";
  const fp = typeof args.file_path === "string" ? args.file_path : "";
  const dp = typeof args.path === "string" ? args.path : "";
  if (tc.name === "read_file" && fp) recordFileTouch(fileMap, fp, workspacePath, err ? "blocks" : "reads", running);
  else if (MUTATING_TOOLS.has(tc.name) && fp) recordFileTouch(fileMap, fp, workspacePath, err ? "blocks" : "edits", running);
  else if (tc.name === "grep" && dp) recordFileTouch(fileMap, dp, workspacePath, err ? "blocks" : "searches", running);
}

function buildModuleClusters(fileMap: Map<string, FileTouchActivity>): ModuleActivityCluster[] {
  const clusterMap = new Map<string, ModuleActivityCluster>();
  for (const f of fileMap.values()) {
    const c = clusterMap.get(f.module) ?? { module: f.module, reads: 0, searches: 0, edits: 0, blocks: 0, isActiveNow: false, files: [] };
    clusterMap.set(f.module, c);
    c.reads += f.reads; c.searches += f.searches; c.edits += f.edits; c.blocks += f.blocks;
    if (f.isActiveNow) c.isActiveNow = true;
    c.files.push(f);
  }
  const modules = [...clusterMap.values()].sort(
    (a, b) =>
      (a.isActiveNow !== b.isActiveNow ? (a.isActiveNow ? -1 : 1) : 0) ||
      b.edits - a.edits || b.reads + b.searches + b.blocks - (a.reads + a.searches + a.blocks) || a.module.localeCompare(b.module),
  );
  for (const m of modules) m.files.sort((a, b) => b.edits - a.edits || b.reads - a.reads || a.path.localeCompare(b.path));
  return modules;
}

export function deriveSessionTrace(
  messages: readonly ChatMessage[],
  streamingDraft: LiveStreamingTraceDraft | null,
  workspacePath: string,
  turnDurationsMs: Readonly<Record<string, number>> = {},
  nowMs = Date.now(),
): SessionTraceSummary {
  const fileMap = new Map<string, FileTouchActivity>();
  const turns: TurnTraceItem[] = [];
  let latestUserPrompt = "", turnCounter = 0;

  const pushTurn = (
    id: string, thinking: string, assistantContent: string, toolCalls: readonly ToolCallRecord[],
    changedFiles: readonly string[], verificationStamp: VerificationStamp | null, checkpointId: string | null,
    explicitDur: number, steps: readonly ModelStepMetric[], inTokens: number, outTokens: number, isStreaming: boolean,
  ) => {
    turnCounter += 1;
    const childrenByParent = new Map<string, ToolCallRecord[]>();
    const rootRecords: ToolCallRecord[] = [];
    const guardrails: GuardrailIntervention[] = [];
    const subagentSet = new Set<string>();
    for (const tc of toolCalls) {
      recordToolFileActivity(fileMap, tc, workspacePath);
      const g = classifyGuardrail(tc);
      if (g) guardrails.push(g);
      if (tc.name === "task" && typeof tc.args?.subagent_type === "string") subagentSet.add(tc.args.subagent_type);
      else if (tc.subagent) subagentSet.add(tc.subagent);
      if (tc.parent_id) childrenByParent.set(tc.parent_id, [...(childrenByParent.get(tc.parent_id) ?? []), tc]);
      else rootRecords.push(tc);
    }
    for (const cf of changedFiles) {
      const norm = normalizeWorkspaceRelPath(cf, workspacePath);
      if (norm && !fileMap.has(norm)) recordFileTouch(fileMap, norm, workspacePath, "edits", false);
    }
    const toolSum = toolCalls.reduce((a, t) => a + (t.duration_ms ?? 0), 0);
    const stepSum = steps.reduce((a, s) => a + (s.duration_ms ?? 0), 0);
    turns.push({
      turnIndex: turnCounter, assistantMessageId: id, isStreaming,
      userPrompt: scrubTraceText(latestUserPrompt), thinking: scrubTraceText(thinking), assistantContent: scrubTraceText(assistantContent),
      durationMs: explicitDur > 0 ? explicitDur : Math.max(stepSum + toolSum, toolSum),
      inputTokens: inTokens, outputTokens: outTokens, steps: [...steps],
      rootTools: rootRecords.map((record) => ({ record, targetSummary: summarizeToolTarget(record, workspacePath), children: childrenByParent.get(record.id) ?? [] })),
      guardrails, subagentTypes: [...subagentSet],
      changedFiles: changedFiles.map((f) => normalizeWorkspaceRelPath(f, workspacePath) || f),
      verificationStamp, checkpointId,
    });
  };

  for (const msg of messages) {
    if (msg.role === "user") { latestUserPrompt = msg.content.trim(); continue; }
    const steps = msg.trace?.steps ?? [];
    pushTurn(
      msg.id, msg.thinking, msg.content, msg.tool_calls, msg.changed_files ?? [],
      msg.verification_stamp ?? null, msg.checkpoint_id ?? null, msg.trace?.duration_ms ?? turnDurationsMs[msg.id] ?? 0,
      steps, msg.trace?.input_tokens ?? steps.reduce((a, s) => a + s.input_tokens, 0),
      msg.trace?.output_tokens ?? steps.reduce((a, s) => a + s.output_tokens, 0), false,
    );
  }
  if (streamingDraft) {
    const steps = streamingDraft.steps ?? [];
    const liveDur = streamingDraft.startedAtMs && streamingDraft.startedAtMs > 0 ? Math.max(0, nowMs - streamingDraft.startedAtMs) : 0;
    pushTurn(
      "streaming-live", streamingDraft.thinking, streamingDraft.content, streamingDraft.tool_calls, [], null, null, liveDur,
      steps, steps.reduce((a, s) => a + s.input_tokens, 0), steps.reduce((a, s) => a + s.output_tokens, 0), true,
    );
  }
  let filesRead = 0, filesEdited = 0;
  for (const f of fileMap.values()) { if (f.reads > 0 || f.searches > 0) filesRead += 1; if (f.edits > 0) filesEdited += 1; }
  return {
    isStreaming: Boolean(streamingDraft), modules: buildModuleClusters(fileMap), turns,
    totals: {
      turnCount: turns.length,
      modelSteps: turns.reduce((a, t) => a + (t.steps.length > 0 ? t.steps.length : 1), 0),
      totalDurationMs: turns.reduce((a, t) => a + t.durationMs, 0),
      inputTokens: turns.reduce((a, t) => a + t.inputTokens, 0),
      outputTokens: turns.reduce((a, t) => a + t.outputTokens, 0),
      toolCalls: turns.reduce((a, t) => a + t.rootTools.reduce((s, rt) => s + 1 + rt.children.length, 0), 0),
      subagentRuns: turns.reduce((a, t) => a + t.rootTools.filter((rt) => rt.record.name === "task").length, 0),
      filesRead, filesEdited, guardrailBlocks: turns.reduce((a, t) => a + t.guardrails.length, 0),
    },
  };
}

export {
  collectTrailIssues,
  toGuardrailInspectPayload,
  toReasoningInspectPayload,
  toSubagentInspectPayload,
  toToolInspectPayload,
} from "./inspectPayloads";
