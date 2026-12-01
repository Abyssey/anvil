import type { ChatMessage, ModelStepMetric, RunMode, Session, ToolCallRecord, VerificationStamp, WorkspaceInfo } from "../api/types";
import type { TrailBoard, TrailComponentNode, TrailInspectPayload, TrailRecentFile, TrailStatus, TrailTaskItem } from "./agenttrailGraph";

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
export interface AgentTrailBoardOptions { hasStreamingContent?: boolean; streamError?: string | null }

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(Bearer\s+)[A-Za-z0-9._-]{6,}/gi, "$1[REDACTED]"],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]"],
  [/\bAIza[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]"],
  [/\bghp_[A-Za-z0-9]{8,}\b/g, "[REDACTED]"],
];

const EXPLORATION_TOOLS = new Set(["ls", "list_files", "glob", "find_files", "grep", "search", "search_files", "read_file", "view_file"]);
const MUTATING_TOOLS = new Set(["write_file", "edit_file", "delete"]);
const VERIFY_CMD_RE = /\b(pytest|vitest|jest|ruff|eslint|tsc|typecheck|npm\s+test|npm\s+run\s+(?:build|test|typecheck|lint)|astryx\s+doctor|cargo\s+test|go\s+test|unittest|playwright)\b/i;

const plural = (n: number, word: string): string => `${n} ${n === 1 ? word : `${word}s`}`;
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
    const scope = dirPath ? ` in ${normalizeWorkspaceRelPath(dirPath, workspacePath) || "/"}` : "";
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
  if (tc.name === "write_todos") return `${Array.isArray(a.todos) ? a.todos.length : 0} task item(s)`;
  return tc.name;
}

export function classifyGuardrail(tc: ToolCallRecord): GuardrailIntervention | null {
  const output = tc.output || "";
  const args = tc.args ?? {};
  let kind: GuardrailKind | null = null;
  let reason = "";
  if (output.includes("[Verification Three-Strike Rule]")) {
    kind = "ThreeStrike";
    reason = "Stopped blind retries after 3 consecutive verification failures";
  } else if (tc.status === "error") {
    const lower = output.toLowerCase();
    if (["unexpected chinese", "cjk han", "fixed-string matching", "blocked unsafe"].some((s) => lower.includes(s))) kind = "LanguageGuard";
    else if (["command blocked:", "shell command denied", "governance/check file"].some((s) => lower.includes(s))) kind = "ShellGuard";
    else if (lower.includes("plan approval required")) kind = "PlanGate";
    else if (lower.includes("read-only")) kind = "ReadOnlyGate";
    else kind = "ToolError";
    reason = scrubTraceText(output.split("\n")[0].slice(0, 120) || `${tc.name} returned error`);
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
  workspacePath: string, turnDurationsMs: Readonly<Record<string, number>> = {},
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
    pushTurn(
      "streaming-live", streamingDraft.thinking, streamingDraft.content, streamingDraft.tool_calls, [], null, null,
      streamingDraft.startedAtMs && streamingDraft.startedAtMs > 0 ? Math.max(0, Date.now() - streamingDraft.startedAtMs) : 0,
      steps, steps.reduce((a, s) => a + s.input_tokens, 0), steps.reduce((a, s) => a + s.output_tokens, 0), true,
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
  return {
    kind: "tool", turnIndex, toolName: tc.name, status: tc.status, targetSummary: summarizeToolTarget(tc, workspacePath),
    command: typeof args.command === "string" ? scrubTraceText(args.command) : undefined,
    argsJson: scrubArgsJson(args), output: scrubTraceText(tc.output || ""),
    durationMs: tc.duration_ms ?? null, subagent: tc.subagent ?? null,
  };
}

export const toGuardrailInspectPayload = (g: GuardrailIntervention, turnIndex: number): Extract<TrailInspectPayload, { kind: "guardrail" }> => ({
  kind: "guardrail", turnIndex, guardrailKind: g.kind, toolName: g.toolName, reason: g.reason,
  command: g.command, argsJson: scrubArgsJson(g.args), fullOutput: g.fullOutput, durationMs: g.durationMs ?? null,
});

export const toReasoningInspectPayload = (turn: TurnTraceItem, step?: ModelStepMetric): Extract<TrailInspectPayload, { kind: "reasoning" }> => ({
  kind: "reasoning", turnIndex: turn.turnIndex,
  ...(step ? { stepIndex: step.step_index, subagent: step.subagent ?? null } : {}),
  thinking: turn.thinking, assistantContent: turn.assistantContent, userPrompt: turn.userPrompt,
  inputTokens: step ? step.input_tokens : turn.inputTokens,
  outputTokens: step ? step.output_tokens : turn.outputTokens,
  durationMs: step ? step.duration_ms : turn.durationMs,
  toolNames: step ? [...step.tool_names] : [],
});

export function toSubagentInspectPayload(rt: NestedToolCallNode, turnIndex: number, workspacePath: string, fallbackType?: string): Extract<TrailInspectPayload, { kind: "subagent" }> {
  const rawType = typeof rt.record.args?.subagent_type === "string" ? rt.record.args.subagent_type.trim() : "";
  const rawDesc = typeof rt.record.args?.description === "string" && rt.record.args.description.trim() ? rt.record.args.description.trim() : rt.targetSummary;
  return {
    kind: "subagent", turnIndex, subagentType: fallbackType || rawType || "subagent",
    description: scrubTraceText(rawDesc), argsJson: scrubArgsJson(rt.record.args),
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
      issues.push(toGuardrailInspectPayload(g, turn.turnIndex));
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

function collectScopedModules(turns: readonly TurnTraceItem[], workspacePath: string): ModuleActivityCluster[] {
  const fileMap = new Map<string, FileTouchActivity>();
  for (const turn of turns) {
    for (const rt of turn.rootTools) for (const tc of [rt.record, ...rt.children]) recordToolFileActivity(fileMap, tc, workspacePath);
    for (const cf of turn.changedFiles) {
      const norm = normalizeWorkspaceRelPath(cf, workspacePath);
      if (norm && !fileMap.has(norm)) recordFileTouch(fileMap, norm, workspacePath, "edits", false);
    }
  }
  return buildModuleClusters(fileMap);
}

export function buildAgentTrailBoard(
  summary: SessionTraceSummary, session: Session | null, workspaceInfo: WorkspaceInfo | null,
  mode: RunMode = "ask", scope: "all" | "latest" = "all", options: AgentTrailBoardOptions = {},
): TrailBoard {
  const workspacePath = session?.workspace_path ?? workspaceInfo?.path ?? "";
  const project = workspaceInfo?.name ?? session?.workspace_path?.split("/").pop() ?? "Anvil Workspace";
  const branch = workspaceInfo?.branch ?? "";
  const modeUpper = mode.toUpperCase();

  const scopedTurns = scope === "latest" && summary.turns.length > 0 ? [summary.turns[summary.turns.length - 1]] : summary.turns;
  const scopedModules = scope === "latest" && summary.turns.length > 1 ? collectScopedModules(scopedTurns, workspacePath) : summary.modules;
  const hasTurns = scopedTurns.length > 0;
  const isLive = scopedTurns.some((t) => t.isStreaming);
  const latestTurn = scopedTurns[scopedTurns.length - 1] ?? null;

  const allRootTools = scopedTurns.flatMap((t) => t.rootTools.map((rt) => ({ turnIndex: t.turnIndex, rt })));
  const allSteps = scopedTurns.flatMap((t) => t.steps.map((step) => ({ turn: t, step })));
  const allGuardrails = scopedTurns.flatMap((t) => t.guardrails.map((g, idx) => ({ turnIndex: t.turnIndex, idx, g })));

  let activeTool: { name: string; target: string } | null = null;
  for (const { rt } of allRootTools) {
    for (const c of rt.children) if (isInFlight(c)) activeTool = { name: c.name, target: summarizeToolTarget(c, workspacePath) };
    if (isInFlight(rt.record)) activeTool = { name: rt.record.name, target: rt.targetSummary };
  }

  const scopedIn = scopedTurns.reduce((a, t) => a + t.inputTokens, 0);
  const scopedOut = scopedTurns.reduce((a, t) => a + t.outputTokens, 0);
  const scopedDur = scopedTurns.reduce((a, t) => a + t.durationMs, 0);
  const scopedSteps = scopedTurns.reduce((a, t) => a + (t.steps.length > 0 ? t.steps.length : 1), 0);
  const tokenLabel = scopedIn + scopedOut > 0 ? `${scopedIn.toLocaleString()} in / ${scopedOut.toLocaleString()} out tok` : undefined;

  const components: TrailComponentNode[] = [];
  const tasks: TrailTaskItem[] = [];
  const pushCard = (node: Omit<TrailComponentNode, "hasBar" | "recentFiles"> & { recentFiles?: TrailRecentFile[] }) =>
    components.push({ hasBar: true, recentFiles: [], ...node });
  const pushToolTask = (id: string, parent: string, title: string, tc: ToolCallRecord, turnIndex?: number, badge?: string) =>
    tasks.push({
      id, parent, title, badge,
      durationLabel: tc.duration_ms != null ? formatDurationCompact(tc.duration_ms) : undefined,
      status: toolStatus(tc), inspect: toToolInspectPayload(tc, workspacePath, turnIndex),
    });

  pushCard({
    id: "stage-ingress", col: 0, kicker: "SessionService · CompositeBackend", title: "Prompt & Context Gate",
    meta: hasTurns ? `${plural(scopedTurns.length, "turn")} · ${modeUpper} mode` : `Standby · ${modeUpper} mode`,
    status: hasTurns ? "done" : "pending", progressPct: hasTurns ? 100 : 0, needs: [],
    footerHint: `${project}${branch ? ` (${branch})` : ""}`,
  });
  if (hasTurns) {
    for (const t of scopedTurns) {
      tasks.push({
        id: `ingress-turn-${t.turnIndex}`, parent: "stage-ingress",
        title: t.userPrompt ? t.userPrompt.slice(0, 64) : `Turn ${t.turnIndex}`, detail: t.userPrompt || undefined,
        badge: t.checkpointId ? `ckpt ${t.checkpointId.slice(0, 8)}` : modeUpper,
        durationLabel: t.durationMs > 0 ? formatDurationCompact(t.durationMs) : undefined,
        status: t.isStreaming ? "active" : "done",
        inspect: { kind: "prompt", turnIndex: t.turnIndex, mode: modeUpper, userPrompt: t.userPrompt, checkpointId: t.checkpointId },
      });
    }
  } else {
    tasks.push({
      id: "ingress-idle", parent: "stage-ingress", title: `Ready in ${modeUpper} mode`, badge: branch || "workspace",
      status: "pending", inspect: { kind: "prompt", mode: modeUpper, userPrompt: "" },
    });
  }

  const exploreCalls = allRootTools.filter(({ rt }) => EXPLORATION_TOOLS.has(rt.record.name.toLowerCase()));
  const exploreRunning = exploreCalls.some(({ rt }) => isInFlight(rt.record));
  const exploreDone = exploreCalls.filter(({ rt }) => !isInFlight(rt.record)).length;
  pushCard({
    id: "stage-explore", col: 1, kicker: "FilesystemBackend · ls / glob / grep / read", title: "Explore Codebase",
    meta: exploreCalls.length > 0 ? `${exploreDone} of ${exploreCalls.length} reads/searches` : hasTurns ? "0 root discovery calls" : "Read-only repo inspection",
    status: exploreRunning ? "active" : exploreCalls.some(({ rt }) => rt.record.status === "error") ? "blocked" : exploreCalls.length > 0 ? "done" : "pending",
    activeWord: exploreRunning ? "Exploring" : undefined,
    progressPct: exploreCalls.length > 0 ? Math.round((exploreDone / exploreCalls.length) * 100) : 0,
    needs: ["stage-ingress"],
  });
  if (exploreCalls.length > 0) {
    exploreCalls.slice(-10).forEach(({ turnIndex, rt }, idx) =>
      pushToolTask(`explore-${idx}-${rt.record.id || idx}`, "stage-explore", `${rt.record.name} · ${rt.targetSummary}`, rt.record, turnIndex),
    );
  } else {
    tasks.push({ id: "explore-empty", parent: "stage-explore", title: "Awaiting ls / grep / read_file calls", status: "pending" });
  }

  const trimmedErr = options.streamError?.trim() || "";
  const executeCalls = allRootTools.filter(({ rt }) => rt.record.name === "execute");
  const verifyRunning = executeCalls.some(({ rt }) => isInFlight(rt.record));
  const anyTodoRunning = allRootTools.some(({ rt }) => rt.record.name === "write_todos" && isInFlight(rt.record));
  const reasonRunning = isLive && ((activeTool === null && !options.hasStreamingContent) || anyTodoRunning);
  const reasonStatus: TrailStatus = trimmedErr ? "blocked" : reasonRunning ? "active" : hasTurns ? "done" : "pending";

  pushCard({
    id: "stage-reason", col: 1, kicker: "ReasoningChatOpenAI · Inference Loop", title: "Model Reasoning & Plan",
    meta: trimmedErr ? scrubTraceText(trimmedErr).slice(0, 48)
      : allSteps.length > 0 ? `${plural(allSteps.length, "step")}${tokenLabel ? ` · ${tokenLabel}` : ""}`
      : hasTurns ? `${scopedSteps} inference pass` : "Thinking · Tool orchestration",
    status: reasonStatus, activeWord: trimmedErr ? "Error" : reasonRunning ? "Thinking" : undefined,
    progressPct: reasonStatus === "done" || reasonStatus === "blocked" ? 100 : reasonRunning ? 60 : 0,
    needs: ["stage-ingress"], links: ["stage-explore"],
  });
  if (allSteps.length > 0) {
    allSteps.slice(-10).forEach(({ turn, step }, idx) => {
      const tokSum = step.input_tokens + step.output_tokens;
      tasks.push({
        id: `reason-${turn.turnIndex}-${step.step_index}-${idx}`, parent: "stage-reason",
        title: `${step.subagent ? `[${step.subagent}] ` : ""}Step ${step.step_index} → ${step.tool_names.length > 0 ? step.tool_names.join(", ") : "final response"}`,
        badge: tokSum > 0 ? `${tokSum} tok` : step.has_thinking ? "think" : undefined,
        durationLabel: step.duration_ms > 0 ? formatDurationCompact(step.duration_ms) : undefined,
        status: reasonRunning && idx === allSteps.length - 1 ? "active" : "done",
        inspect: toReasoningInspectPayload(turn, step),
      });
    });
  } else {
    tasks.push({
      id: "reason-empty", parent: "stage-reason",
      title: hasTurns ? "Single-pass tool invocation" : "Awaiting model inference",
      status: hasTurns ? "done" : "pending",
      ...(latestTurn ? { inspect: toReasoningInspectPayload(latestTurn) } : {}),
    });
  }
  if (trimmedErr) {
    const cleanErr = scrubTraceText(trimmedErr);
    tasks.push({
      id: "reason-stream-error", parent: "stage-reason", title: `[StreamError] ${cleanErr.slice(0, 44)}`,
      detail: cleanErr, badge: "Error", status: "blocked",
      inspect: { kind: "stream_error", errorMessage: cleanErr, mode: modeUpper, userPrompt: latestTurn?.userPrompt ?? "" },
    });
  }

  const subGroups = new Map<string, { type: string; runs: Array<{ turnIndex: number; rt: NestedToolCallNode }>; running: boolean; errored: boolean }>();
  for (const { turnIndex, rt } of allRootTools) {
    if (rt.record.name !== "task") continue;
    const key = (typeof rt.record.args?.subagent_type === "string" ? rt.record.args.subagent_type.trim() : "") || "subagent";
    const g = subGroups.get(key) ?? { type: key, runs: [], running: false, errored: false };
    subGroups.set(key, g);
    g.runs.push({ turnIndex, rt });
    if (isInFlight(rt.record) || rt.children.some(isInFlight)) g.running = true;
    else if (rt.record.status === "error") g.errored = true;
  }

  const subagentNodeIds: string[] = [];
  [...subGroups.values()].slice(0, 4).forEach((group, gIdx) => {
    const nodeId = `sub-${gIdx}`;
    subagentNodeIds.push(nodeId);
    const totalKids = group.runs.reduce((a, r) => a + r.rt.children.length, 0);
    const doneRuns = group.runs.filter((r) => !isInFlight(r.rt.record) && !r.rt.children.some(isInFlight)).length;
    pushCard({
      id: nodeId, col: 2, kicker: "Isolated Subagent · stateless_per_call", title: `Subagent: ${group.type}`,
      meta: `${doneRuns} of ${group.runs.length} runs · ${totalKids} child calls`,
      status: group.running ? "active" : group.errored ? "blocked" : "done",
      activeWord: group.running ? "Delegating" : undefined,
      progressPct: group.runs.length > 0 ? Math.round((doneRuns / group.runs.length) * 100) : 0,
      needs: ["stage-explore", "stage-reason"],
    });
    group.runs.forEach(({ turnIndex, rt }, runIdx) => {
      const subPayload = toSubagentInspectPayload(rt, turnIndex, workspacePath, group.type);
      tasks.push({
        id: `${nodeId}-run-${runIdx}`, parent: nodeId, title: subPayload.description,
        durationLabel: rt.record.duration_ms != null ? formatDurationCompact(rt.record.duration_ms) : undefined,
        status: isInFlight(rt.record) ? "active" : rt.record.status === "error" ? "blocked" : "done",
        inspect: subPayload,
      });
      rt.children.slice(0, 6).forEach((child, cIdx) =>
        pushToolTask(`${nodeId}-child-${runIdx}-${cIdx}`, nodeId, `↳ ${child.name} · ${summarizeToolTarget(child, workspacePath)}`, child, turnIndex),
      );
    });
  });

  const hasToolsRan = allRootTools.length > 0;
  const guardStatus: TrailStatus = allGuardrails.length > 0 ? (isLive ? "active" : "blocked") : hasToolsRan ? "done" : "pending";
  pushCard({
    id: "stage-guard", col: 2, kicker: "tree-sitter-bash · CJKGuard · PlanGate", title: "Middleware & ShellGuard",
    meta: allGuardrails.length > 0 ? plural(allGuardrails.length, "intervention") : hasToolsRan ? "All checks clean" : "Runtime safety policy",
    status: guardStatus, activeWord: guardStatus === "active" ? "Self-Correcting" : undefined,
    progressPct: allGuardrails.length > 0 || hasToolsRan ? 100 : 0, needs: ["stage-reason"],
    links: subagentNodeIds.length > 0 ? [subagentNodeIds[subagentNodeIds.length - 1]] : undefined,
  });
  if (allGuardrails.length > 0) {
    for (const { turnIndex, idx, g } of allGuardrails) {
      tasks.push({
        id: `guard-${turnIndex}-${idx}`, parent: "stage-guard", title: `[${g.kind}] ${g.toolName}`,
        detail: g.reason, badge: "Blocked", status: "blocked", inspect: toGuardrailInspectPayload(g, turnIndex),
      });
    }
  } else {
    tasks.push({
      id: "guard-clean", parent: "stage-guard",
      title: hasToolsRan ? "All safety & path checks passed" : "AST & governance guards armed",
      badge: "Clean", status: hasToolsRan ? "done" : "pending",
    });
  }

  const col3Needs = subagentNodeIds.length > 0 ? [...subagentNodeIds, "stage-guard"] : ["stage-explore", "stage-guard"];
  const col3NodeIds: string[] = [];
  const fileToolMap = new Map<string, ToolCallRecord>();
  for (const { rt } of allRootTools) {
    for (const tc of [rt.record, ...rt.children]) {
      const fp = typeof tc.args?.file_path === "string" ? normalizeWorkspaceRelPath(tc.args.file_path, workspacePath) : "";
      if (fp) fileToolMap.set(fp, tc);
    }
  }

  if (scopedModules.length > 0) {
    scopedModules.slice(0, 5).forEach((mod, idx) => {
      const nodeId = `mod-${idx}`;
      col3NodeIds.push(nodeId);
      const readTotal = mod.reads + mod.searches;
      const stats = [readTotal > 0 ? `${readTotal} read` : "", mod.edits > 0 ? `${mod.edits} edited` : "", mod.blocks > 0 ? `${mod.blocks} blocked` : ""].filter(Boolean);
      const modStatus: TrailStatus = mod.isActiveNow ? "active" : mod.blocks > 0 && mod.edits === 0 ? "blocked" : "done";
      pushCard({
        id: nodeId, col: 3, kicker: "Workspace Module", title: mod.module, meta: stats.join(" · ") || "Touched",
        status: modStatus, activeWord: mod.isActiveNow ? (mod.edits > 0 ? "Editing" : "Reading") : undefined,
        progressPct: modStatus === "active" ? 65 : 100, needs: col3Needs,
        recentFiles: mod.files.slice(0, 4).map((f) => ({ file: f.path.split("/").pop() ?? f.path, count: f.reads + f.searches + f.edits, editable: f.edits > 0 })),
      });
      mod.files.slice(0, 8).forEach((file, fIdx) => {
        const base = file.path.split("/").pop() ?? file.path;
        const bp = [file.reads + file.searches > 0 ? `R:${file.reads + file.searches}` : "", file.edits > 0 ? `W:${file.edits}` : "", file.blocks > 0 ? `B:${file.blocks}` : ""].filter(Boolean);
        const lastTouch = fileToolMap.get(file.path);
        tasks.push({
          id: `${nodeId}-file-${fIdx}`, parent: nodeId, title: base, detail: file.path !== base ? file.path : undefined,
          badge: file.edits > 0 ? `${bp.join(" ")} · Diff` : bp.join(" "),
          status: file.isActiveNow ? "active" : file.blocks > 0 && file.edits === 0 ? "blocked" : "done",
          filePath: file.path, editable: file.edits > 0,
          inspect: lastTouch
            ? { ...toToolInspectPayload(lastTouch, workspacePath), filePath: file.path, editable: file.edits > 0 }
            : {
                kind: "tool", toolName: file.edits > 0 ? "edit_file" : "read_file",
                status: file.blocks > 0 ? "error" : "success", targetSummary: file.path,
                argsJson: scrubArgsJson({ file_path: file.path }), output: `${file.path} (${bp.join(", ") || "touched"})`,
                filePath: file.path, editable: file.edits > 0,
              },
        });
      });
    });
  } else {
    col3NodeIds.push("stage-exec");
    const hasMutating = allRootTools.some(({ rt }) => MUTATING_TOOLS.has(rt.record.name));
    const execActive = allRootTools.some(({ rt }) => (MUTATING_TOOLS.has(rt.record.name) || (rt.record.name === "execute" && !isVerifyExec(rt.record))) && isInFlight(rt.record));
    pushCard({
      id: "stage-exec", col: 3, kicker: "LocalShellBackend · Workspace I/O", title: "Workspace Execution",
      meta: hasMutating ? "File mutations applied" : "No file modifications yet",
      status: execActive ? "active" : hasTurns ? "done" : "pending", activeWord: execActive ? "Executing" : undefined,
      progressPct: hasTurns ? 100 : 0, needs: col3Needs,
    });
    tasks.push({ id: "exec-idle", parent: "stage-exec", title: hasTurns ? "No workspace modules modified" : "Awaiting edits or commands", status: hasTurns ? "done" : "pending" });
  }

  const latestStamp = latestTurn?.verificationStamp ?? null;
  const verifyCmds = executeCalls.filter(({ rt }) => isVerifyExec(rt.record));
  const verifyExecCalls = verifyCmds.length > 0 ? verifyCmds : executeCalls;
  const verifyErrored = verifyExecCalls.some(({ rt }) => rt.record.status === "error");
  const synthesizingLive = isLive && (verifyRunning || Boolean(options.hasStreamingContent && (hasToolsRan || allSteps.length > 0)));
  const verifyStatus: TrailStatus = synthesizingLive ? "active"
    : latestStamp === "failed" || (verifyErrored && !isLive && latestStamp !== "passed") ? "blocked"
    : hasTurns && !isLive ? "done" : "pending";

  pushCard({
    id: "stage-verify", col: 4, kicker: "VerificationMiddleware · Response", title: "Verification & Synthesis",
    meta: verifyStatus === "active" ? (verifyRunning ? "Running local checks..." : "Streaming final response...")
      : latestStamp === "passed" ? `Verified · ${formatDurationCompact(scopedDur)}`
      : verifyStatus === "blocked" ? "Verification or command failed"
      : hasTurns ? `Completed · ${formatDurationCompact(scopedDur)}` : "Final gate & answer synthesis",
    status: verifyStatus, activeWord: verifyRunning ? "Verifying" : synthesizingLive ? "Synthesizing" : undefined,
    progressPct: verifyStatus === "done" || verifyStatus === "blocked" ? 100 : verifyStatus === "active" ? 75 : 0,
    needs: col3NodeIds,
  });
  verifyExecCalls.slice(-6).forEach(({ turnIndex, rt }, idx) =>
    pushToolTask(`verify-cmd-${idx}`, "stage-verify", `execute · ${rt.targetSummary}`, rt.record, turnIndex, rt.record.status === "error" ? "Failed" : "Ran"),
  );
  if (hasTurns && !isLive && latestTurn) {
    tasks.push({
      id: "verify-summary", parent: "stage-verify",
      title: latestStamp === "passed" ? "Checks verified before completion" : latestStamp === "failed" ? "Checks failed — review output" : "Assistant response finalized",
      badge: latestStamp === "passed" ? "Verified" : undefined,
      durationLabel: scopedDur > 0 ? formatDurationCompact(scopedDur) : undefined,
      status: latestStamp === "failed" ? "blocked" : "done", inspect: toReasoningInspectPayload(latestTurn),
    });
  } else if (!hasTurns || verifyExecCalls.length === 0) {
    tasks.push({
      id: "verify-idle", parent: "stage-verify",
      title: synthesizingLive ? "Synthesizing verified response..." : "Awaiting final verification & reply",
      status: synthesizingLive ? "active" : "pending",
    });
  }

  const headline = isLive
    ? activeTool ? `Running ${activeTool.name}` : options.hasStreamingContent ? "Streaming final response" : "Reasoning & planning next step"
    : latestTurn?.userPrompt || (hasTurns ? "Run complete" : "Pipeline standby — send a prompt to watch live execution");

  return {
    project, branch, components, tasks,
    hud: {
      isLive, mode: modeUpper, stepLabel: `${plural(scopedTurns.length, "turn")} · ${plural(scopedSteps, "step")}`,
      durationLabel: formatDurationCompact(scopedDur), headline: scrubTraceText(headline),
      activeToolName: activeTool?.name, activeToolTarget: activeTool?.target, tokenLabel,
    },
  };
}
