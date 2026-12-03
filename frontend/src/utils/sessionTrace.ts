import type {
  ChatMessage, ModelStepMetric, PendingInterrupt, RunMode, Session, ToolCallRecord, VerificationStamp, WorkspaceInfo,
} from "../api/types";
import type {
  TrailBoard, TrailCalledToolSummary, TrailComponentNode, TrailInspectPayload,
  TrailKeyValue, TrailRecentFile, TrailStatus, TrailTaskItem,
} from "./agenttrailGraph";
import { inferCodeLanguage } from "./codeLanguage";

export interface LiveStreamingTraceDraft {
  thinking: string; content: string; tool_calls: ToolCallRecord[]; steps?: ModelStepMetric[]; startedAtMs?: number | null;
}
export type GuardrailKind = "LanguageGuard" | "ShellGuard" | "PlanGate" | "ReadOnlyGate" | "ThreeStrike" | "ToolError";
export interface GuardrailIntervention {
  kind: GuardrailKind; toolName: string; reason: string; toolCallId: string;
  command?: string; args: Record<string, unknown>; fullOutput: string; durationMs?: number | null;
}
export interface NestedToolCallNode { record: ToolCallRecord; targetSummary: string; children: ToolCallRecord[] }
export interface FileTouchActivity {
  path: string; module: string; reads: number; searches: number; edits: number; blocks: number; isActiveNow: boolean;
}
export interface ModuleActivityCluster {
  module: string; reads: number; searches: number; edits: number; blocks: number; isActiveNow: boolean; files: FileTouchActivity[];
}
export interface TurnTraceItem {
  turnIndex: number; assistantMessageId: string; isStreaming: boolean; userPrompt: string;
  thinking: string; assistantContent: string; durationMs: number; inputTokens: number; outputTokens: number;
  steps: ModelStepMetric[]; rootTools: NestedToolCallNode[]; guardrails: GuardrailIntervention[];
  subagentTypes: string[]; changedFiles: string[]; verificationStamp: VerificationStamp | null; checkpointId: string | null;
}
export interface SessionTraceTotals {
  turnCount: number; modelSteps: number; totalDurationMs: number; inputTokens: number; outputTokens: number;
  toolCalls: number; subagentRuns: number; filesRead: number; filesEdited: number; guardrailBlocks: number;
}
export interface SessionTraceSummary {
  isStreaming: boolean; totals: SessionTraceTotals; modules: ModuleActivityCluster[]; turns: TurnTraceItem[];
}
export interface AgentTrailBoardOptions {
  hasStreamingContent?: boolean;
  streamError?: string | null;
  nowMs?: number;
}

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(Bearer\s+)[A-Za-z0-9._-]{6,}/gi, "$1[REDACTED]"],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]"],
  [/\bAIza[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]"],
  [/\bghp_[A-Za-z0-9]{8,}\b/g, "[REDACTED]"],
];

const EXPLORATION_TOOLS = new Set(["ls", "list_files", "glob", "find_files", "grep", "search", "search_files", "read_file", "view_file"]);
const MUTATING_TOOLS = new Set(["write_file", "edit_file", "delete"]);
const VERIFY_CMD_RE = /\b(pytest|vitest|jest|ruff|eslint|tsc|typecheck|npm\s+test|npm\s+run\s+(?:build|test|typecheck|lint)|astryx\s+doctor|cargo\s+test|go\s+test|unittest|playwright)\b/i;

const isInFlight = (tc: ToolCallRecord): boolean => tc.status === "running" || tc.status === "pending";
const toolStatus = (tc: ToolCallRecord): TrailStatus =>
  isInFlight(tc) ? "active" : tc.status === "error" || tc.status === "cancelled" ? "blocked" : "done";
const isVerifyExec = (tc: ToolCallRecord): boolean =>
  tc.name === "execute" && typeof tc.args?.command === "string" && VERIFY_CMD_RE.test(tc.args.command);

export const scrubTraceText = (raw: string): string =>
  SECRET_PATTERNS.reduce((out, [pat, rep]) => out.replace(pat, rep), raw);

export function scrubArgsJson(args: Record<string, unknown> | undefined): string {
  try { return scrubTraceText(JSON.stringify(args ?? {}, null, 2)); } catch { return "{}"; }
}

export function normalizeWorkspaceRelPath(rawPath: string, workspacePath: string): string {
  let cleaned = rawPath.trim().replace(/\\/g, "/");
  if (!cleaned) return "";
  const normWs = workspacePath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (normWs && cleaned.startsWith(`${normWs}/`)) cleaned = cleaned.slice(normWs.length + 1);
  else if (normWs && cleaned === normWs) return ".";
  return /^\/(artifacts|memories|skills)(\/|$)/.test(cleaned) ? cleaned : cleaned.replace(/^\/+/, "");
}

export function classifyModulePath(normPath: string): string {
  if (!normPath || normPath === ".") return "(workspace root)";
  for (const v of ["/artifacts", "/memories", "/skills"]) if (normPath.startsWith(v)) return v;
  const segs = normPath.split("/").filter(Boolean);
  if (segs.length <= 1) return "(workspace root)";
  const dirs = segs.slice(0, -1);
  if (dirs[0] === "backend" && dirs[1] === "app" && dirs[2] === "domains") return dirs.slice(0, 4).join("/");
  if (dirs[0] === "frontend" && dirs[1] === "src") return dirs.slice(0, 3).join("/");
  return dirs.slice(0, Math.min(2, dirs.length)).join("/");
}

export function summarizeToolTarget(tc: ToolCallRecord, workspacePath: string): string {
  const a = tc.args ?? {};
  const str = (k: string): string => (typeof a[k] === "string" ? a[k] : "");
  const filePath = str("file_path"), dirPath = str("path"), pattern = str("pattern");
  if (filePath) return normalizeWorkspaceRelPath(filePath, workspacePath) || filePath;
  if (tc.name === "grep" && pattern) {
    const scope = dirPath ? ` (${normalizeWorkspaceRelPath(dirPath, workspacePath) || "/"})` : "";
    return scrubTraceText(`"${pattern.slice(0, 48)}"${scope}`);
  }
  if ((tc.name === "ls" || tc.name === "glob") && (pattern || dirPath)) {
    const target = normalizeWorkspaceRelPath(dirPath || "/", workspacePath) || "/";
    return pattern ? `${pattern} (${target})` : target;
  }
  if (tc.name === "execute" && str("command")) return scrubTraceText(str("command").replace(/\s+/g, " ").trim().slice(0, 64));
  if (tc.name === "task") {
    const sub = str("subagent_type") || "subagent";
    return str("description") ? `${sub}: ${scrubTraceText(str("description").slice(0, 56))}` : sub;
  }
  if (tc.name === "write_todos") return `할 일 ${Array.isArray(a.todos) ? a.todos.length : 0}건`;
  if (tc.name === "ask_user") return `질문 ${Array.isArray(a.questions) ? a.questions.length : 1}개`;
  return tc.name;
}

export function buildEditToolDiffPreview(filePath: string, oldStr: string, newStr: string): string {
  const oldLines = oldStr.split("\n");
  const newLines = newStr.split("\n");
  return [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
    ...oldLines.map((l) => `-${scrubTraceText(l)}`),
    ...newLines.map((l) => `+${scrubTraceText(l)}`),
  ].join("\n");
}

export function extractToolInputItems(tc: ToolCallRecord, workspacePath: string): TrailKeyValue[] {
  const a = tc.args ?? {};
  const str = (k: string): string => (typeof a[k] === "string" ? scrubTraceText(a[k]) : "");
  const num = (k: string): number | null => (typeof a[k] === "number" ? a[k] : null);
  const items: TrailKeyValue[] = [];
  const rawFp = str("file_path");
  const normFp = rawFp ? normalizeWorkspaceRelPath(rawFp, workspacePath) || rawFp : "";

  if (tc.name === "read_file" && normFp) {
    items.push({ label: "대상 파일", value: normFp, code: true });
    const off = num("offset"), lim = num("limit");
    if (off !== null || lim !== null) items.push({ label: "읽기 범위", value: `offset ${off ?? 0}, limit ${lim ?? 2000}` });
  } else if (tc.name === "edit_file" && normFp) {
    items.push({ label: "수정 파일", value: normFp, code: true });
    if (a.replace_all === true) items.push({ label: "치환 범위", value: "전체 일치 치환 (replace_all)" });
  } else if (tc.name === "write_file" && normFp) {
    items.push({ label: "작성 파일", value: normFp, code: true });
    const c = str("content");
    if (c) items.push({ label: "작성 분량", value: `${c.split("\n").length}줄 (${c.length.toLocaleString()}자)` });
  } else if (tc.name === "delete" && normFp) {
    items.push({ label: "삭제 대상", value: normFp, code: true });
  } else if (tc.name === "grep") {
    if (str("pattern")) items.push({ label: "검색어", value: str("pattern"), code: true });
    const dp = str("path");
    items.push({ label: "탐색 경로", value: dp ? normalizeWorkspaceRelPath(dp, workspacePath) || dp : "/", code: true });
    if (str("glob")) items.push({ label: "파일 필터", value: str("glob"), code: true });
  } else if (tc.name === "ls" || tc.name === "glob") {
    if (str("pattern")) items.push({ label: "패턴", value: str("pattern"), code: true });
    const dp = str("path");
    items.push({ label: "탐색 경로", value: dp ? normalizeWorkspaceRelPath(dp, workspacePath) || dp : "/", code: true });
  } else if (tc.name === "execute" && str("command")) {
    items.push({ label: "실행 명령어", value: str("command"), code: true });
  } else if (tc.name === "task") {
    if (str("subagent_type")) items.push({ label: "서브에이전트", value: str("subagent_type"), code: true });
    if (str("description")) items.push({ label: "요약", value: str("description") });
  } else if (tc.name === "write_todos" && Array.isArray(a.todos)) {
    items.push({ label: "할 일 항목", value: `${a.todos.length}개 갱신` });
  } else if (tc.name === "ask_user" && Array.isArray(a.questions)) {
    items.push({ label: "질문 목록", value: `${a.questions.length}개 질문` });
  }
  return items;
}

export function classifyGuardrail(tc: ToolCallRecord): GuardrailIntervention | null {
  const output = tc.output || "";
  const args = tc.args ?? {};
  let kind: GuardrailKind | null = null;
  let reason = "";
  if (output.includes("[Verification Three-Strike Rule]")) {
    kind = "ThreeStrike";
    reason = "검증 명령 3회 연속 실패로 자동 재시도 중단";
  } else if (tc.status === "error") {
    const lower = output.toLowerCase();
    if (["unexpected chinese", "cjk han", "fixed-string matching", "blocked unsafe"].some((s) => lower.includes(s))) kind = "LanguageGuard";
    else if (["command blocked:", "shell command denied", "governance/check file", "governance file"].some((s) => lower.includes(s))) kind = "ShellGuard";
    else if (lower.includes("plan approval required")) kind = "PlanGate";
    else if (lower.includes("read-only") || lower.includes("disabled in ask mode")) kind = "ReadOnlyGate";
    else kind = "ToolError";
    reason = scrubTraceText(output.split("\n")[0].slice(0, 140) || `${tc.name} 호출 오류`);
  }
  return kind ? {
    kind, toolName: tc.name, reason, toolCallId: tc.id,
    command: typeof args.command === "string" ? scrubTraceText(args.command) : undefined,
    args, fullOutput: scrubTraceText(output || `${tc.name} returned error`), durationMs: tc.duration_ms ?? null,
  } : null;
}

function recordFileTouch(
  fileMap: Map<string, FileTouchActivity>, rawPath: string, workspacePath: string,
  kind: "reads" | "searches" | "edits" | "blocks", isActiveNow: boolean,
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
  const modules = [...clusterMap.values()].sort((a, b) =>
    (a.isActiveNow !== b.isActiveNow ? (a.isActiveNow ? -1 : 1) : 0) ||
    b.edits - a.edits ||
    b.reads + b.searches + b.blocks - (a.reads + a.searches + a.blocks) ||
    a.module.localeCompare(b.module),
  );
  for (const m of modules) m.files.sort((a, b) => b.edits - a.edits || b.reads - a.reads || a.path.localeCompare(b.path));
  return modules;
}

export function deriveSessionTrace(
  messages: readonly ChatMessage[], streamingDraft: LiveStreamingTraceDraft | null,
  workspacePath: string, turnDurationsMs: Readonly<Record<string, number>> = {}, nowMs = Date.now(),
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
      msg.verification_stamp ?? null, msg.checkpoint_id ?? null,
      msg.trace?.duration_ms ?? turnDurationsMs[msg.id] ?? 0, steps,
      msg.trace?.input_tokens ?? steps.reduce((a, s) => a + s.input_tokens, 0),
      msg.trace?.output_tokens ?? steps.reduce((a, s) => a + s.output_tokens, 0),
      false,
    );
  }

  if (streamingDraft) {
    const steps = streamingDraft.steps ?? [];
    const liveDur = streamingDraft.startedAtMs && streamingDraft.startedAtMs > 0 ? Math.max(0, nowMs - streamingDraft.startedAtMs) : 0;
    pushTurn(
      "streaming-live", streamingDraft.thinking, streamingDraft.content, streamingDraft.tool_calls, [], null, null,
      liveDur, steps, steps.reduce((a, s) => a + s.input_tokens, 0), steps.reduce((a, s) => a + s.output_tokens, 0), true,
    );
  }

  let filesRead = 0, filesEdited = 0;
  for (const f of fileMap.values()) {
    if (f.reads > 0 || f.searches > 0) filesRead += 1;
    if (f.edits > 0) filesEdited += 1;
  }

  return {
    isStreaming: Boolean(streamingDraft),
    modules: buildModuleClusters(fileMap),
    turns,
    totals: {
      turnCount: turns.length,
      modelSteps: turns.reduce((a, t) => a + (t.steps.length > 0 ? t.steps.length : 1), 0),
      totalDurationMs: turns.reduce((a, t) => a + t.durationMs, 0),
      inputTokens: turns.reduce((a, t) => a + t.inputTokens, 0),
      outputTokens: turns.reduce((a, t) => a + t.outputTokens, 0),
      toolCalls: turns.reduce((a, t) => a + t.rootTools.reduce((s, rt) => s + 1 + rt.children.length, 0), 0),
      subagentRuns: turns.reduce((a, t) => a + t.rootTools.filter((rt) => rt.record.name === "task").length, 0),
      filesRead, filesEdited,
      guardrailBlocks: turns.reduce((a, t) => a + t.guardrails.length, 0),
    },
  };
}

export const formatDurationCompact = (ms: number): string =>
  ms <= 0 ? "0ms" : ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;

export function toToolInspectPayload(tc: ToolCallRecord, workspacePath: string, turnIndex?: number): Extract<TrailInspectPayload, { kind: "tool" }> {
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
    inputItems: extractToolInputItems(tc, workspacePath),
    diffPreview, writtenContent, outputLanguage,
    argsJson: scrubArgsJson(args), output: scrubTraceText(tc.output || ""),
    durationMs: tc.duration_ms ?? null, subagent: tc.subagent ?? null,
    ...(normFp ? { filePath: normFp, editable: isWorkspaceEdit } : {}),
  };
}

export function toGuardrailInspectPayload(g: GuardrailIntervention, turnIndex: number, workspacePath = ""): Extract<TrailInspectPayload, { kind: "guardrail" }> {
  const fakeRecord: ToolCallRecord = { id: g.toolCallId, name: g.toolName, args: g.args, output: g.fullOutput, status: "error", duration_ms: g.durationMs };
  return {
    kind: "guardrail", turnIndex, guardrailKind: g.kind, toolName: g.toolName, reason: g.reason,
    command: g.command, inputItems: extractToolInputItems(fakeRecord, workspacePath),
    argsJson: scrubArgsJson(g.args), fullOutput: g.fullOutput, durationMs: g.durationMs ?? null,
  };
}

export function toReasoningInspectPayload(
  turn: TurnTraceItem, step?: ModelStepMetric, stepTools: readonly NestedToolCallNode[] = [], workspacePath = "", stepTitle?: string,
): Extract<TrailInspectPayload, { kind: "reasoning" }> {
  const stepThk = step?.thinking ? scrubTraceText(step.thinking) : (turn.steps.length <= 1 || !step ? turn.thinking : turn.thinking);
  const calledTools: TrailCalledToolSummary[] = stepTools.map((rt) => ({
    id: rt.record.id, name: rt.record.name, target: rt.targetSummary, status: rt.record.status,
    durationMs: rt.record.duration_ms ?? null,
    inspect: rt.record.name === "task"
      ? toSubagentInspectPayload(rt, turn.turnIndex, workspacePath)
      : (classifyGuardrail(rt.record)
          ? toGuardrailInspectPayload(classifyGuardrail(rt.record) as GuardrailIntervention, turn.turnIndex, workspacePath)
          : toToolInspectPayload(rt.record, workspacePath, turn.turnIndex)),
  }));
  return {
    kind: "reasoning", turnIndex: turn.turnIndex,
    ...(step ? { stepIndex: step.step_index, subagent: step.subagent ?? null } : {}),
    stepTitle, thinking: stepThk, assistantContent: turn.assistantContent, userPrompt: turn.userPrompt,
    inputTokens: step ? step.input_tokens : turn.inputTokens,
    outputTokens: step ? step.output_tokens : turn.outputTokens,
    durationMs: step ? step.duration_ms : turn.durationMs,
    toolNames: step ? [...step.tool_names] : stepTools.map((t) => t.record.name),
    calledTools,
    isStreaming: turn.isStreaming,
  };
}

export function toSubagentInspectPayload(rt: NestedToolCallNode, turnIndex: number, workspacePath: string, fallbackType?: string): Extract<TrailInspectPayload, { kind: "subagent" }> {
  const rawType = typeof rt.record.args?.subagent_type === "string" ? rt.record.args.subagent_type.trim() : "";
  const rawDesc = typeof rt.record.args?.description === "string" && rt.record.args.description.trim() ? rt.record.args.description.trim() : rt.targetSummary;
  const rawPrompt = typeof rt.record.args?.prompt === "string" && rt.record.args.prompt.trim() ? scrubTraceText(rt.record.args.prompt.trim()) : undefined;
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

export function collectTrailIssues(
  summary: SessionTraceSummary, streamError: string | null | undefined, mode: RunMode, workspacePath = "",
): TrailInspectPayload[] {
  const issues: TrailInspectPayload[] = [];
  const latestTurn = summary.turns[summary.turns.length - 1] ?? null;
  if (streamError?.trim()) {
    issues.push({ kind: "stream_error", errorMessage: scrubTraceText(streamError.trim()), mode: mode.toUpperCase(), userPrompt: latestTurn?.userPrompt ?? "" });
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

interface PartitionedStep {
  stepIndex: number;
  metric?: ModelStepMetric;
  tools: NestedToolCallNode[];
}

function partitionTurnSteps(turn: TurnTraceItem): PartitionedStep[] {
  const rootSteps = turn.steps.filter((s) => !s.subagent);
  const byId = new Map<string, NestedToolCallNode>();
  for (const rt of turn.rootTools) if (rt.record.id) byId.set(rt.record.id, rt);
  const used = new Set<NestedToolCallNode>();
  const buckets: PartitionedStep[] = [];
  let seqCursor = 0;

  for (const step of rootSteps) {
    const matched: NestedToolCallNode[] = [];
    if (step.tool_call_ids && step.tool_call_ids.length > 0) {
      for (const tid of step.tool_call_ids) {
        const node = byId.get(tid);
        if (node && !used.has(node)) { matched.push(node); used.add(node); }
      }
    } else if (step.tool_names.length > 0) {
      let needed = step.tool_names.length;
      while (seqCursor < turn.rootTools.length && needed > 0) {
        const cand = turn.rootTools[seqCursor++];
        if (!used.has(cand)) { matched.push(cand); used.add(cand); needed -= 1; }
      }
    }
    if (matched.length > 0 || step.tool_names.length > 0) {
      buckets.push({ stepIndex: step.step_index, metric: step, tools: matched });
    } else if (rootSteps.length === 1 && turn.rootTools.length === 0) {
      buckets.push({ stepIndex: step.step_index, metric: step, tools: [] });
    }
  }

  const remaining = turn.rootTools.filter((rt) => !used.has(rt));
  if (remaining.length > 0) {
    const nextIdx = (buckets[buckets.length - 1]?.stepIndex ?? 0) + 1;
    buckets.push({ stepIndex: nextIdx, tools: remaining });
  }
  return buckets;
}

function describeStepCategory(stepIdx: number, tools: readonly NestedToolCallNode[], workspacePath: string): string {
  if (tools.length === 0) return `Step ${stepIdx} · 추론 및 요약`;
  const names = tools.map((t) => t.record.name);
  if (names.every((n) => n === "ask_user")) return `Step ${stepIdx} · 요구사항 질문`;
  if (names.every((n) => n === "write_todos")) return `Step ${stepIdx} · 작업 계획 정리`;
  if (names.some((n) => n === "task")) {
    const subs = [...new Set(tools.filter((t) => t.record.name === "task").map((t) => String(t.record.args?.subagent_type || "explorer")))];
    return `Step ${stepIdx} · 서브에이전트 (${subs.join(", ")})`;
  }
  const edits = tools.filter((t) => MUTATING_TOOLS.has(t.record.name));
  if (edits.length > 0) {
    const firstFp = typeof edits[0].record.args?.file_path === "string"
      ? normalizeWorkspaceRelPath(edits[0].record.args.file_path, workspacePath)
      : "";
    if (firstFp === "/artifacts/implementation_plan.md") return `Step ${stepIdx} · 구현 계획서 작성`;
    if (firstFp === "/artifacts/walkthrough.md") return `Step ${stepIdx} · 결과 리포트 기록`;
    const base = firstFp.split("/").pop() || "파일";
    return edits.length === 1 ? `Step ${stepIdx} · 파일 수정 (${base})` : `Step ${stepIdx} · 파일 ${edits.length}개 수정`;
  }
  if (tools.some((t) => isVerifyExec(t.record))) return `Step ${stepIdx} · 검증 테스트 실행`;
  if (names.some((n) => n === "execute")) return `Step ${stepIdx} · 셸 명령 실행`;
  if (names.every((n) => EXPLORATION_TOOLS.has(n))) {
    return tools.length === 1 ? `Step ${stepIdx} · 코드 탐색 (${names[0]})` : `Step ${stepIdx} · 코드 탐색 (${tools.length}건)`;
  }
  return `Step ${stepIdx} · 도구 실행 (${tools.length}건)`;
}

function interruptMeta(pending: PendingInterrupt): { title: string; badge: string; summary: string } {
  if (pending.kind === "user_question") {
    const firstQ = pending.questions?.[0]?.question ?? pending.summary;
    return { title: "사용자 질문 응답 대기", badge: "응답 대기", summary: firstQ };
  }
  if (pending.kind === "plan_review") {
    return { title: "구현 계획서 승인 대기", badge: "Proceed 대기", summary: pending.summary || "implementation_plan.md 검토 후 승인해주세요." };
  }
  return {
    title: "셸 명령 실행 승인 대기",
    badge: "승인 대기",
    summary: pending.command ? scrubTraceText(pending.command) : pending.summary,
  };
}

export function buildAgentTrailBoard(
  summary: SessionTraceSummary, session: Session | null, workspaceInfo: WorkspaceInfo | null,
  mode: RunMode = "ask", scope: "all" | "latest" = "all", options: AgentTrailBoardOptions = {},
): TrailBoard {
  const workspacePath = session?.workspace_path ?? workspaceInfo?.path ?? "";
  const project = workspaceInfo?.name ?? session?.workspace_path?.split("/").pop() ?? "Workspace";
  const branch = workspaceInfo?.branch ?? "";
  const modeUpper = mode.toUpperCase();
  const trimmedErr = options.streamError?.trim() ? scrubTraceText(options.streamError.trim()) : "";
  const pending = session?.pending_interrupt ?? null;

  const scopedTurns = scope === "latest" && summary.turns.length > 0 ? [summary.turns[summary.turns.length - 1]] : summary.turns;
  const isLive = scopedTurns.some((t) => t.isStreaming);
  const scopedIn = scopedTurns.reduce((a, t) => a + t.inputTokens, 0);
  const scopedOut = scopedTurns.reduce((a, t) => a + t.outputTokens, 0);
  const scopedDur = scopedTurns.reduce((a, t) => a + t.durationMs, 0);
  const scopedSteps = scopedTurns.reduce((a, t) => a + (t.steps.length > 0 ? t.steps.length : 1), 0);
  const tokenLabel = scopedIn + scopedOut > 0 ? `${scopedIn.toLocaleString()} in / ${scopedOut.toLocaleString()} out tok` : undefined;

  const components: TrailComponentNode[] = [];
  const tasks: TrailTaskItem[] = [];
  let activeNodeId: string | null = null;
  let activeTool: { name: string; target: string } | null = null;
  let prevTurnTailId: string | null = null;

  if (scopedTurns.length === 0) {
    const idleId = "turn-0-standby";
    components.push({
      id: idleId, band: 0, col: 0,
      title: `실행 대기 중 (${modeUpper} 모드)`,
      meta: "프롬프트를 전송하면 시간순 실행 흐름이 여기에 표시됩니다.",
      status: "pending", progressPct: 0, hasBar: false, needs: [], recentFiles: [],
      footerHint: `${project}${branch ? ` (${branch})` : ""}`,
      inspect: { kind: "prompt", mode: modeUpper, userPrompt: "" },
    });
    if (trimmedErr) {
      const errId = "turn-0-error";
      activeNodeId = errId;
      components.push({
        id: errId, band: 0, col: 1,
        title: "실행 오류 발생",
        meta: trimmedErr.slice(0, 56),
        status: "blocked", activeWord: "오류", progressPct: 100, hasBar: true,
        needs: [idleId], recentFiles: [],
        inspect: { kind: "stream_error", errorMessage: trimmedErr, mode: modeUpper, userPrompt: "" },
      });
    }
  }

  for (let bandIdx = 0; bandIdx < scopedTurns.length; bandIdx += 1) {
    const turn = scopedTurns[bandIdx];
    const isLastTurn = bandIdx === scopedTurns.length - 1;
    let col = 0;
    const promptId = `turn-${turn.turnIndex}-prompt`;
    const promptInspect: TrailInspectPayload = {
      kind: "prompt", turnIndex: turn.turnIndex, mode: modeUpper,
      userPrompt: turn.userPrompt, checkpointId: turn.checkpointId,
    };
    components.push({
      id: promptId, band: bandIdx, col,
      title: `Turn ${turn.turnIndex} · 요청`,
      meta: turn.userPrompt ? turn.userPrompt.replace(/\s+/g, " ").slice(0, 52) : `${modeUpper} 실행`,
      status: "done", progressPct: 100, hasBar: false, needs: [],
      links: prevTurnTailId ? [prevTurnTailId] : undefined,
      recentFiles: [],
      footerHint: turn.checkpointId ? `ckpt ${turn.checkpointId.slice(0, 7)}` : `${modeUpper} 모드`,
      inspect: promptInspect,
    });
    tasks.push({
      id: `${promptId}-task`, parent: promptId,
      title: turn.userPrompt ? turn.userPrompt.slice(0, 56) : `Turn ${turn.turnIndex} 프롬프트`,
      detail: turn.userPrompt || undefined,
      badge: modeUpper,
      status: "done",
      inspect: promptInspect,
    });

    let prevNeeds: string[] = [promptId];
    const stepBuckets = partitionTurnSteps(turn);

    for (const bucket of stepBuckets) {
      col += 1;
      const stepNodeId = `turn-${turn.turnIndex}-step-${bucket.stepIndex}`;
      const stepTitle = describeStepCategory(bucket.stepIndex, bucket.tools, workspacePath);
      const runningInStep = bucket.tools.find((rt) => isInFlight(rt.record) || rt.children.some(isInFlight));
      const blockedInStep = bucket.tools.some((rt) => rt.record.status === "error" || rt.record.status === "cancelled");
      const doneCount = bucket.tools.filter((rt) => !isInFlight(rt.record)).length;
      const stepStatus: TrailStatus = runningInStep ? "active" : blockedInStep ? "blocked" : "done";

      if (runningInStep) {
        const runningChild = runningInStep.children.find(isInFlight);
        activeTool = runningChild
          ? { name: runningChild.name, target: summarizeToolTarget(runningChild, workspacePath) }
          : { name: runningInStep.record.name, target: runningInStep.targetSummary };
        activeNodeId = stepNodeId;
      }

      const stepDur = bucket.metric?.duration_ms ?? bucket.tools.reduce((a, t) => a + (t.record.duration_ms ?? 0), 0);
      const stepTok = (bucket.metric?.input_tokens ?? 0) + (bucket.metric?.output_tokens ?? 0);
      const recentFiles: TrailRecentFile[] = [];
      for (const rt of bucket.tools) {
        const rawFp = typeof rt.record.args?.file_path === "string" ? normalizeWorkspaceRelPath(rt.record.args.file_path, workspacePath) : "";
        if (rawFp && !rawFp.startsWith("/artifacts")) {
          const base = rawFp.split("/").pop() ?? rawFp;
          const editable = MUTATING_TOOLS.has(rt.record.name) && rt.record.status === "success";
          if (!recentFiles.some((f) => f.file === base)) recentFiles.push({ file: base, count: 1, editable });
        }
      }

      const stepInspect = toReasoningInspectPayload(turn, bucket.metric, bucket.tools, workspacePath, stepTitle);
      const metaText = runningInStep && activeTool
        ? `실행 중: ${activeTool.name} · ${activeTool.target}`
        : bucket.tools.length === 1
          ? `${bucket.tools[0].record.name} · ${bucket.tools[0].targetSummary}`
          : bucket.tools.length > 1
            ? `${doneCount}/${bucket.tools.length} 완료${stepTok > 0 ? ` · ${stepTok.toLocaleString()} tok` : ""}`
            : stepTok > 0 ? `${stepTok.toLocaleString()} tok 추론` : "모델 추론 완료";

      components.push({
        id: stepNodeId, band: bandIdx, col,
        title: stepTitle,
        meta: metaText,
        status: stepStatus,
        activeWord: stepStatus === "active" ? "실행 중" : stepStatus === "blocked" ? "차단·오류" : undefined,
        progressPct: bucket.tools.length > 0 ? Math.round((doneCount / bucket.tools.length) * 100) : 100,
        hasBar: true,
        needs: prevNeeds,
        recentFiles,
        footerHint: stepDur > 0 ? formatDurationCompact(stepDur) : undefined,
        inspect: stepInspect,
      });

      tasks.push({
        id: `${stepNodeId}-reason`,
        parent: stepNodeId,
        title: `Step ${bucket.stepIndex} 추론 및 입출력 요약`,
        badge: stepTok > 0 ? `${stepTok} tok` : bucket.metric?.has_thinking ? "think" : undefined,
        durationLabel: stepDur > 0 ? formatDurationCompact(stepDur) : undefined,
        status: stepStatus === "active" ? "active" : "done",
        inspect: stepInspect,
      });

      bucket.tools.forEach((rt, tIdx) => {
        const guard = classifyGuardrail(rt.record);
        if (guard) {
          tasks.push({
            id: `${stepNodeId}-guard-${rt.record.id || tIdx}`,
            parent: stepNodeId,
            title: `[${guard.kind}] ${rt.record.name} 차단`,
            detail: guard.reason,
            badge: "차단됨",
            status: "blocked",
            inspect: toGuardrailInspectPayload(guard, turn.turnIndex, workspacePath),
          });
          return;
        }
        const toolPayload = rt.record.name === "task"
          ? toSubagentInspectPayload(rt, turn.turnIndex, workspacePath)
          : toToolInspectPayload(rt.record, workspacePath, turn.turnIndex);
        tasks.push({
          id: `${stepNodeId}-tool-${rt.record.id || tIdx}`,
          parent: stepNodeId,
          title: `${rt.record.name} · ${rt.targetSummary}`,
          badge: toolPayload.kind === "tool" && toolPayload.editable ? "Diff" : undefined,
          durationLabel: rt.record.duration_ms != null ? formatDurationCompact(rt.record.duration_ms) : undefined,
          status: toolStatus(rt.record),
          ...(toolPayload.kind === "tool" && toolPayload.editable && toolPayload.filePath
            ? { filePath: toolPayload.filePath, editable: true }
            : {}),
          inspect: toolPayload,
        });
      });

      const subRuns = bucket.tools.filter((rt) => rt.record.name === "task");
      if (subRuns.length > 0) {
        col += 1;
        const branchIds: string[] = [];
        subRuns.forEach((subRt, sIdx) => {
          const subId = `${stepNodeId}-sub-${sIdx}`;
          branchIds.push(subId);
          const subPayload = toSubagentInspectPayload(subRt, turn.turnIndex, workspacePath);
          const subRunning = isInFlight(subRt.record) || subRt.children.some(isInFlight);
          const subStatus: TrailStatus = subRunning ? "active" : subRt.record.status === "error" ? "blocked" : "done";
          if (subRunning) activeNodeId = subId;

          components.push({
            id: subId, band: bandIdx, col,
            title: `서브에이전트 · ${subPayload.subagentType}`,
            meta: subPayload.description,
            status: subStatus,
            activeWord: subRunning ? "탐색 중" : undefined,
            progressPct: subRunning ? 65 : 100,
            hasBar: true,
            needs: [stepNodeId],
            recentFiles: [],
            footerHint: `${subRt.children.length}개 내부 호출`,
            inspect: subPayload,
          });
          tasks.push({
            id: `${subId}-report`, parent: subId,
            title: `${subPayload.subagentType} 리포트 및 지시문`,
            durationLabel: subRt.record.duration_ms != null ? formatDurationCompact(subRt.record.duration_ms) : undefined,
            status: subStatus,
            inspect: subPayload,
          });
          subRt.children.slice(0, 8).forEach((child, cIdx) => {
            tasks.push({
              id: `${subId}-child-${child.id || cIdx}`,
              parent: subId,
              title: `↳ ${child.name} · ${summarizeToolTarget(child, workspacePath)}`,
              durationLabel: child.duration_ms != null ? formatDurationCompact(child.duration_ms) : undefined,
              status: toolStatus(child),
              inspect: toToolInspectPayload(child, workspacePath, turn.turnIndex),
            });
          });
        });
        prevNeeds = branchIds;
      } else {
        prevNeeds = [stepNodeId];
      }
    }

    if (turn.isStreaming) {
      if (!activeTool) {
        col += 1;
        const frontierId = `turn-${turn.turnIndex}-frontier`;
        activeNodeId = frontierId;
        const isWritingReply = Boolean(options.hasStreamingContent);
        const liveSnippet = isWritingReply
          ? turn.assistantContent.replace(/\s+/g, " ").trim().slice(-54)
          : turn.thinking.replace(/\s+/g, " ").trim().slice(-54);
        const frontierInspect = toReasoningInspectPayload(
          turn, undefined, [], workspacePath, isWritingReply ? "최종 답변 작성 중" : "모델 추론 및 다음 단계 계획 중",
        );
        components.push({
          id: frontierId, band: bandIdx, col,
          title: isWritingReply ? "최종 답변 작성 중" : "모델 추론 및 계획 수립 중",
          meta: liveSnippet || (isWritingReply ? "응답 토큰 스트리밍 중..." : "컨텍스트 분석 및 다음 도구 결정 중..."),
          status: "active",
          activeWord: `${isWritingReply ? "답변 생성" : "추론 중"} · ${formatDurationCompact(turn.durationMs)}`,
          progressPct: isWritingReply ? 80 : 45,
          hasBar: true,
          needs: prevNeeds,
          recentFiles: [],
          inspect: frontierInspect,
        });
        tasks.push({
          id: `${frontierId}-live`, parent: frontierId,
          title: isWritingReply ? "실시간 응답 스트림 보기" : "실시간 사고(<think>) 스트림 보기",
          durationLabel: formatDurationCompact(turn.durationMs),
          status: "active",
          inspect: frontierInspect,
        });
        prevTurnTailId = frontierId;
      } else {
        prevTurnTailId = prevNeeds[0] ?? promptId;
      }
      continue;
    }

    if (isLastTurn && pending) {
      col += 1;
      const intId = `turn-${turn.turnIndex}-interrupt`;
      activeNodeId = intId;
      const meta = interruptMeta(pending);
      const intPayload: TrailInspectPayload = {
        kind: "interrupt",
        turnIndex: turn.turnIndex,
        interruptKind: pending.kind,
        title: meta.title,
        summary: scrubTraceText(meta.summary),
        command: pending.command ? scrubTraceText(pending.command) : null,
        questions: pending.questions?.map((q) => scrubTraceText(q.question)),
      };
      components.push({
        id: intId, band: bandIdx, col,
        title: meta.title,
        meta: meta.summary.slice(0, 52),
        status: "active",
        activeWord: meta.badge,
        progressPct: 50,
        hasBar: true,
        needs: prevNeeds,
        recentFiles: [],
        inspect: intPayload,
      });
      tasks.push({
        id: `${intId}-detail`, parent: intId,
        title: meta.summary.slice(0, 56),
        badge: meta.badge,
        status: "active",
        inspect: intPayload,
      });
      prevTurnTailId = intId;
      continue;
    }

    if (isLastTurn && trimmedErr) {
      col += 1;
      const errId = `turn-${turn.turnIndex}-error`;
      activeNodeId = errId;
      const errPayload: TrailInspectPayload = {
        kind: "stream_error", errorMessage: trimmedErr, mode: modeUpper, userPrompt: turn.userPrompt,
      };
      components.push({
        id: errId, band: bandIdx, col,
        title: "실행 오류 중단",
        meta: trimmedErr.slice(0, 52),
        status: "blocked",
        activeWord: "오류",
        progressPct: 100,
        hasBar: true,
        needs: prevNeeds,
        recentFiles: [],
        inspect: errPayload,
      });
      tasks.push({
        id: `${errId}-detail`, parent: errId,
        title: trimmedErr.slice(0, 56),
        badge: "오류",
        status: "blocked",
        inspect: errPayload,
      });
      prevTurnTailId = errId;
      continue;
    }

    col += 1;
    const doneId = `turn-${turn.turnIndex}-done`;
    const stamp = turn.verificationStamp;
    const doneStatus: TrailStatus = stamp === "failed" ? "blocked" : "done";
    const doneTitle = stamp === "passed" ? "검증 통과 · 답변 완료" : stamp === "failed" ? "검증 실패 · 답변 완료" : "답변 완료";
    const finalInspect = toReasoningInspectPayload(turn, undefined, [], workspacePath, `Turn ${turn.turnIndex} 최종 응답`);
    const editedRecent: TrailRecentFile[] = turn.changedFiles.slice(0, 3).map((fp) => ({
      file: fp.split("/").pop() ?? fp, count: 1, editable: true,
    }));

    components.push({
      id: doneId, band: bandIdx, col,
      title: doneTitle,
      meta: turn.assistantContent ? turn.assistantContent.replace(/\s+/g, " ").slice(0, 52) : formatDurationCompact(turn.durationMs),
      status: doneStatus,
      progressPct: 100,
      hasBar: false,
      needs: prevNeeds,
      recentFiles: editedRecent,
      footerHint: turn.durationMs > 0 ? formatDurationCompact(turn.durationMs) : undefined,
      inspect: finalInspect,
    });
    tasks.push({
      id: `${doneId}-answer`, parent: doneId,
      title: "최종 응답 전문 보기",
      badge: stamp === "passed" ? "Verified" : stamp === "failed" ? "Failed" : undefined,
      durationLabel: turn.durationMs > 0 ? formatDurationCompact(turn.durationMs) : undefined,
      status: doneStatus,
      inspect: finalInspect,
    });
    turn.changedFiles.slice(0, 6).forEach((fp, fIdx) => {
      const base = fp.split("/").pop() ?? fp;
      tasks.push({
        id: `${doneId}-diff-${fIdx}`, parent: doneId,
        title: `${base} 변경분 확인`,
        detail: fp,
        badge: "Diff",
        status: "done",
        filePath: fp,
        editable: true,
      });
    });
    prevTurnTailId = doneId;
    if (isLastTurn && activeNodeId === null) activeNodeId = doneId;
  }

  const latestTurn = scopedTurns[scopedTurns.length - 1] ?? null;
  const headline = isLive
    ? activeTool
      ? `${activeTool.name} 실행 중 (${activeTool.target})`
      : options.hasStreamingContent
        ? "최종 답변 작성 중"
        : `추론 및 계획 수립 중 (${formatDurationCompact(latestTurn?.durationMs ?? 0)})`
    : pending
      ? interruptMeta(pending).title
      : trimmedErr
        ? `실행 오류: ${trimmedErr.slice(0, 48)}`
        : latestTurn
          ? `${scopedTurns.length}개 턴 완료 (${formatDurationCompact(scopedDur)})`
          : "실행 대기 중";

  return {
    project,
    branch,
    components,
    tasks,
    activeNodeId,
    hud: {
      isLive,
      isAwaitingApproval: Boolean(pending),
      mode: modeUpper,
      stepLabel: `${scopedTurns.length}턴 · ${scopedSteps}스텝`,
      durationLabel: formatDurationCompact(scopedDur),
      headline: scrubTraceText(headline),
      activeNodeId,
      activeToolName: activeTool?.name,
      activeToolTarget: activeTool?.target,
      tokenLabel,
    },
  };
}
