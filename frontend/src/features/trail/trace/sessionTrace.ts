import type { ChatMessage, ModelStepMetric, ToolCallRecord, VerificationStamp } from "@/features/sessions";
import { scrubTraceText } from "./scrub";
import { classifyGuardrail, classifyModulePath, MUTATING_TOOLS, normalizeWorkspaceRelPath, summarizeToolTarget } from "./toolSummary";
import type { FileTouchActivity, GuardrailIntervention, LiveStreamingTraceDraft, ModuleActivityCluster, SessionTraceSummary, TurnTraceItem } from "./types";

interface RecordFileTouchParams {
  fileMap: Map<string, FileTouchActivity>;
  rawPath: string;
  workspacePath: string;
  kind: "reads" | "searches" | "edits" | "blocks";
  isActiveNow: boolean;
}

function recordFileTouch({
  fileMap,
  rawPath,
  workspacePath,
  kind,
  isActiveNow,
}: RecordFileTouchParams): void {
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
  const isActiveNow = tc.status === "running", isError = tc.status === "error";
  const filePath = typeof args.file_path === "string" ? args.file_path : "";
  const dirPath = typeof args.path === "string" ? args.path : "";
  if (tc.name === "read_file" && filePath) {
    recordFileTouch({ fileMap, rawPath: filePath, workspacePath, kind: isError ? "blocks" : "reads", isActiveNow });
  } else if (MUTATING_TOOLS.has(tc.name) && filePath) {
    recordFileTouch({ fileMap, rawPath: filePath, workspacePath, kind: isError ? "blocks" : "edits", isActiveNow });
  } else if (tc.name === "grep" && dirPath) {
    recordFileTouch({ fileMap, rawPath: dirPath, workspacePath, kind: isError ? "blocks" : "searches", isActiveNow });
  }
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

  interface PushTurnInput {
    id: string;
    thinking: string;
    assistantContent: string;
    toolCalls: readonly ToolCallRecord[];
    changedFiles: readonly string[];
    verificationStamp: VerificationStamp | null;
    checkpointId: string | null;
    explicitDurationMs: number;
    steps: readonly ModelStepMetric[];
    inputTokens: number;
    outputTokens: number;
    isStreaming: boolean;
  }

  const pushTurn = ({
    id, thinking, assistantContent, toolCalls, changedFiles, verificationStamp,
    checkpointId, explicitDurationMs, steps, inputTokens, outputTokens, isStreaming,
  }: PushTurnInput) => {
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
      if (tc.parent_id) {
        const list = childrenByParent.get(tc.parent_id);
        if (list) list.push(tc);
        else childrenByParent.set(tc.parent_id, [tc]);
      } else {
        rootRecords.push(tc);
      }
    }
    for (const changedFile of changedFiles) {
      const norm = normalizeWorkspaceRelPath(changedFile, workspacePath);
      if (norm && !fileMap.has(norm)) {
        recordFileTouch({ fileMap, rawPath: norm, workspacePath, kind: "edits", isActiveNow: false });
      }
    }
    const toolSum = toolCalls.reduce((a, t) => a + (t.duration_ms ?? 0), 0);
    const stepSum = steps.reduce((a, s) => a + (s.duration_ms ?? 0), 0);
    turns.push({
      turnIndex: turnCounter, assistantMessageId: id, isStreaming,
      userPrompt: scrubTraceText(latestUserPrompt), thinking: scrubTraceText(thinking), assistantContent: scrubTraceText(assistantContent),
      durationMs: explicitDurationMs > 0 ? explicitDurationMs : Math.max(stepSum + toolSum, toolSum),
      inputTokens, outputTokens, steps: [...steps],
      rootTools: rootRecords.map((record) => ({ record, targetSummary: summarizeToolTarget(record, workspacePath), children: childrenByParent.get(record.id) ?? [] })),
      guardrails, subagentTypes: [...subagentSet],
      changedFiles: changedFiles.map((f) => normalizeWorkspaceRelPath(f, workspacePath) || f),
      verificationStamp, checkpointId,
    });
  };

  for (const msg of messages) {
    if (msg.role === "user") { latestUserPrompt = msg.content.trim(); continue; }
    const steps = msg.trace?.steps ?? [];
    pushTurn({
      id: msg.id,
      thinking: msg.thinking,
      assistantContent: msg.content,
      toolCalls: msg.tool_calls,
      changedFiles: msg.changed_files ?? [],
      verificationStamp: msg.verification_stamp ?? null,
      checkpointId: msg.checkpoint_id ?? null,
      explicitDurationMs: msg.trace?.duration_ms ?? turnDurationsMs[msg.id] ?? 0,
      steps,
      inputTokens: msg.trace?.input_tokens ?? steps.reduce((a, s) => a + s.input_tokens, 0),
      outputTokens: msg.trace?.output_tokens ?? steps.reduce((a, s) => a + s.output_tokens, 0),
      isStreaming: false,
    });
  }
  if (streamingDraft) {
    const steps = streamingDraft.steps ?? [];
    const liveDurationMs = streamingDraft.startedAtMs && streamingDraft.startedAtMs > 0 ? Math.max(0, nowMs - streamingDraft.startedAtMs) : 0;
    pushTurn({
      id: "streaming-live",
      thinking: streamingDraft.thinking,
      assistantContent: streamingDraft.content,
      toolCalls: streamingDraft.tool_calls,
      changedFiles: [],
      verificationStamp: null,
      checkpointId: null,
      explicitDurationMs: liveDurationMs,
      steps,
      inputTokens: steps.reduce((a, s) => a + s.input_tokens, 0),
      outputTokens: steps.reduce((a, s) => a + s.output_tokens, 0),
      isStreaming: true,
    });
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
