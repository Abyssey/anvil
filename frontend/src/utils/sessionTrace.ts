import type {
  ChatMessage,
  ModelStepMetric,
  RunMode,
  Session,
  ToolCallRecord,
  VerificationStamp,
  WorkspaceInfo,
} from "../api/types";
import type {
  TrailBoard,
  TrailComponentNode,
  TrailInspectPayload,
  TrailRecentFile,
  TrailStatus,
  TrailTaskItem,
} from "./agenttrailGraph";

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

const SECRET_SCRUB_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/(Bearer\s+)[A-Za-z0-9._-]{6,}/gi, "$1[REDACTED]"],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]"],
  [/\bAIza[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]"],
  [/\bghp_[A-Za-z0-9]{8,}\b/g, "[REDACTED]"],
];

export function scrubTraceText(raw: string): string {
  let out = raw;
  for (const [pattern, replacement] of SECRET_SCRUB_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function scrubArgsJson(args: Record<string, unknown> | undefined): string {
  try {
    return scrubTraceText(JSON.stringify(args ?? {}, null, 2));
  } catch {
    return "{}";
  }
}

export function normalizeWorkspaceRelPath(rawPath: string, workspacePath: string): string {
  let cleaned = rawPath.trim().replace(/\\/g, "/");
  if (!cleaned) return "";
  const normWs = workspacePath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (normWs && cleaned.startsWith(`${normWs}/`)) {
    cleaned = cleaned.slice(normWs.length + 1);
  } else if (normWs && cleaned === normWs) {
    return ".";
  }
  if (
    cleaned.startsWith("/artifacts/") ||
    cleaned === "/artifacts" ||
    cleaned.startsWith("/memories/") ||
    cleaned === "/memories" ||
    cleaned.startsWith("/skills/") ||
    cleaned === "/skills"
  ) {
    return cleaned;
  }
  return cleaned.replace(/^\/+/, "");
}

export function classifyModulePath(normPath: string): string {
  if (!normPath || normPath === ".") return "(workspace root)";
  if (normPath.startsWith("/artifacts")) return "/artifacts";
  if (normPath.startsWith("/memories")) return "/memories";
  if (normPath.startsWith("/skills")) return "/skills";

  const segments = normPath.split("/").filter(Boolean);
  if (segments.length <= 1) return "(workspace root)";
  const dirSegments = segments.slice(0, -1);
  if (dirSegments[0] === "backend" && dirSegments[1] === "app" && dirSegments[2] === "domains") {
    return dirSegments.slice(0, 4).join("/");
  }
  if (dirSegments[0] === "frontend" && dirSegments[1] === "src") {
    return dirSegments.slice(0, 3).join("/");
  }
  return dirSegments.slice(0, Math.min(2, dirSegments.length)).join("/");
}

export function summarizeToolTarget(tc: ToolCallRecord, workspacePath: string): string {
  const args = tc.args ?? {};
  const filePath = typeof args.file_path === "string" ? args.file_path : "";
  const dirPath = typeof args.path === "string" ? args.path : "";
  const pattern = typeof args.pattern === "string" ? args.pattern : "";
  const command = typeof args.command === "string" ? args.command : "";
  const description = typeof args.description === "string" ? args.description : "";

  if (filePath) {
    return normalizeWorkspaceRelPath(filePath, workspacePath) || filePath;
  }
  if (tc.name === "grep" && pattern) {
    const scope = dirPath ? ` in ${normalizeWorkspaceRelPath(dirPath, workspacePath) || "/"}` : "";
    return scrubTraceText(`"${pattern.slice(0, 48)}"${scope}`);
  }
  if ((tc.name === "ls" || tc.name === "glob") && (pattern || dirPath)) {
    const target = normalizeWorkspaceRelPath(dirPath || "/", workspacePath) || "/";
    return pattern ? `${pattern} (${target})` : target;
  }
  if (tc.name === "execute" && command) {
    return scrubTraceText(command.replace(/\s+/g, " ").trim().slice(0, 64));
  }
  if (tc.name === "task") {
    const subType = typeof args.subagent_type === "string" ? args.subagent_type : "subagent";
    return description ? `${subType}: ${scrubTraceText(description.slice(0, 56))}` : subType;
  }
  if (tc.name === "write_todos") {
    const todos = Array.isArray(args.todos) ? args.todos.length : 0;
    return `${todos} task item(s)`;
  }
  return tc.name;
}

export function classifyGuardrail(tc: ToolCallRecord): GuardrailIntervention | null {
  const output = tc.output || "";
  const args = tc.args ?? {};
  const command = typeof args.command === "string" ? scrubTraceText(args.command) : undefined;
  const fullOutput = scrubTraceText(output || `${tc.name} returned error`);
  let kind: GuardrailKind | null = null;
  let reason = "";

  if (output.includes("[Verification Three-Strike Rule]")) {
    kind = "ThreeStrike";
    reason = "Stopped blind retries after 3 consecutive verification failures";
  } else if (tc.status === "error") {
    const lower = output.toLowerCase();
    if (
      lower.includes("unexpected chinese") ||
      lower.includes("cjk han") ||
      lower.includes("fixed-string matching") ||
      lower.includes("blocked unsafe")
    ) {
      kind = "LanguageGuard";
    } else if (
      lower.includes("command blocked:") ||
      lower.includes("shell command denied") ||
      lower.includes("governance/check file")
    ) {
      kind = "ShellGuard";
    } else if (lower.includes("plan approval required")) {
      kind = "PlanGate";
    } else if (lower.includes("read-only")) {
      kind = "ReadOnlyGate";
    } else {
      kind = "ToolError";
    }
    reason = scrubTraceText(output.split("\n")[0].slice(0, 120) || `${tc.name} returned error`);
  }

  if (kind === null) {
    return null;
  }
  return {
    kind,
    toolName: tc.name,
    reason,
    toolCallId: tc.id,
    command,
    args,
    fullOutput,
    durationMs: tc.duration_ms ?? null,
  };
}

function recordFileTouch(
  fileMap: Map<string, FileTouchActivity>,
  rawPath: string,
  workspacePath: string,
  kind: "read" | "search" | "edit" | "block",
  isActiveNow: boolean,
): void {
  const norm = normalizeWorkspaceRelPath(rawPath, workspacePath);
  if (!norm || norm === ".") return;
  const mod = classifyModulePath(norm);
  let entry = fileMap.get(norm);
  if (!entry) {
    entry = {
      path: norm,
      module: mod,
      reads: 0,
      searches: 0,
      edits: 0,
      blocks: 0,
      isActiveNow: false,
    };
    fileMap.set(norm, entry);
  }
  if (kind === "read") entry.reads += 1;
  else if (kind === "search") entry.searches += 1;
  else if (kind === "edit") entry.edits += 1;
  else if (kind === "block") entry.blocks += 1;
  if (isActiveNow) entry.isActiveNow = true;
}

function recordToolFileActivity(
  fileMap: Map<string, FileTouchActivity>,
  tc: ToolCallRecord,
  workspacePath: string,
): void {
  const args = tc.args ?? {};
  const isRunning = tc.status === "running";
  const isError = tc.status === "error";
  const filePath = typeof args.file_path === "string" ? args.file_path : "";
  const dirPath = typeof args.path === "string" ? args.path : "";

  if (tc.name === "read_file" && filePath) {
    recordFileTouch(fileMap, filePath, workspacePath, isError ? "block" : "read", isRunning);
  } else if ((tc.name === "write_file" || tc.name === "edit_file" || tc.name === "delete") && filePath) {
    recordFileTouch(fileMap, filePath, workspacePath, isError ? "block" : "edit", isRunning);
  } else if (tc.name === "grep" && dirPath) {
    recordFileTouch(fileMap, dirPath, workspacePath, isError ? "block" : "search", isRunning);
  }
}

export function deriveSessionTrace(
  messages: readonly ChatMessage[],
  streamingDraft: LiveStreamingTraceDraft | null,
  workspacePath: string,
  turnDurationsMs: Readonly<Record<string, number>> = {},
): SessionTraceSummary {
  const fileMap = new Map<string, FileTouchActivity>();
  const turns: TurnTraceItem[] = [];

  let latestUserPrompt = "";
  let turnCounter = 0;

  const processAssistantEntry = (
    id: string,
    thinking: string,
    assistantContent: string,
    toolCalls: readonly ToolCallRecord[],
    changedFiles: readonly string[],
    verificationStamp: VerificationStamp | null,
    checkpointId: string | null,
    explicitDurationMs: number,
    steps: readonly ModelStepMetric[],
    inTokens: number,
    outTokens: number,
    isLive: boolean,
  ): void => {
    turnCounter += 1;
    const childrenByParent = new Map<string, ToolCallRecord[]>();
    const rootRecords: ToolCallRecord[] = [];
    const guardrails: GuardrailIntervention[] = [];
    const subagentSet = new Set<string>();

    for (const tc of toolCalls) {
      recordToolFileActivity(fileMap, tc, workspacePath);
      const g = classifyGuardrail(tc);
      if (g) {
        guardrails.push(g);
      }
      if (tc.name === "task" && typeof tc.args?.subagent_type === "string") {
        subagentSet.add(tc.args.subagent_type);
      } else if (tc.subagent) {
        subagentSet.add(tc.subagent);
      }

      if (tc.parent_id) {
        const list = childrenByParent.get(tc.parent_id) ?? [];
        list.push(tc);
        childrenByParent.set(tc.parent_id, list);
      } else {
        rootRecords.push(tc);
      }
    }

    for (const cf of changedFiles) {
      const norm = normalizeWorkspaceRelPath(cf, workspacePath);
      if (norm && !fileMap.has(norm)) {
        recordFileTouch(fileMap, norm, workspacePath, "edit", false);
      }
    }

    const rootTools: NestedToolCallNode[] = rootRecords.map((rec) => ({
      record: rec,
      targetSummary: summarizeToolTarget(rec, workspacePath),
      children: childrenByParent.get(rec.id) ?? [],
    }));

    const toolSumMs = toolCalls.reduce((acc, t) => acc + (t.duration_ms ?? 0), 0);
    const stepSumMs = steps.reduce((acc, s) => acc + (s.duration_ms ?? 0), 0);
    const effectiveDuration =
      explicitDurationMs > 0 ? explicitDurationMs : Math.max(stepSumMs + toolSumMs, toolSumMs);

    turns.push({
      turnIndex: turnCounter,
      assistantMessageId: id,
      isStreaming: isLive,
      userPrompt: scrubTraceText(latestUserPrompt),
      thinking: scrubTraceText(thinking),
      assistantContent: scrubTraceText(assistantContent),
      durationMs: effectiveDuration,
      inputTokens: inTokens,
      outputTokens: outTokens,
      steps: [...steps],
      rootTools,
      guardrails,
      subagentTypes: [...subagentSet],
      changedFiles: changedFiles.map((f) => normalizeWorkspaceRelPath(f, workspacePath) || f),
      verificationStamp,
      checkpointId,
    });
  };

  for (const msg of messages) {
    if (msg.role === "user") {
      latestUserPrompt = msg.content.trim();
      continue;
    }
    const trace = msg.trace ?? null;
    const steps = trace?.steps ?? [];
    const inTokens = trace?.input_tokens ?? steps.reduce((a, s) => a + s.input_tokens, 0);
    const outTokens = trace?.output_tokens ?? steps.reduce((a, s) => a + s.output_tokens, 0);
    const dur = trace?.duration_ms ?? turnDurationsMs[msg.id] ?? 0;

    processAssistantEntry(
      msg.id,
      msg.thinking,
      msg.content,
      msg.tool_calls,
      msg.changed_files ?? [],
      msg.verification_stamp ?? null,
      msg.checkpoint_id ?? null,
      dur,
      steps,
      inTokens,
      outTokens,
      false,
    );
  }

  if (streamingDraft) {
    const liveSteps = streamingDraft.steps ?? [];
    const inTok = liveSteps.reduce((a, s) => a + s.input_tokens, 0);
    const outTok = liveSteps.reduce((a, s) => a + s.output_tokens, 0);
    const liveDur =
      streamingDraft.startedAtMs && streamingDraft.startedAtMs > 0
        ? Math.max(0, Date.now() - streamingDraft.startedAtMs)
        : 0;
    processAssistantEntry(
      "streaming-live",
      streamingDraft.thinking,
      streamingDraft.content,
      streamingDraft.tool_calls,
      [],
      null,
      null,
      liveDur,
      liveSteps,
      inTok,
      outTok,
      true,
    );
  }

  const clusterMap = new Map<string, ModuleActivityCluster>();
  let filesReadCount = 0;
  let filesEditedCount = 0;

  for (const fileAct of fileMap.values()) {
    if (fileAct.reads > 0 || fileAct.searches > 0) filesReadCount += 1;
    if (fileAct.edits > 0) filesEditedCount += 1;

    let cluster = clusterMap.get(fileAct.module);
    if (!cluster) {
      cluster = {
        module: fileAct.module,
        reads: 0,
        searches: 0,
        edits: 0,
        blocks: 0,
        isActiveNow: false,
        files: [],
      };
      clusterMap.set(fileAct.module, cluster);
    }
    cluster.reads += fileAct.reads;
    cluster.searches += fileAct.searches;
    cluster.edits += fileAct.edits;
    cluster.blocks += fileAct.blocks;
    if (fileAct.isActiveNow) cluster.isActiveNow = true;
    cluster.files.push(fileAct);
  }

  const modules = [...clusterMap.values()].sort((a, b) => {
    if (a.isActiveNow !== b.isActiveNow) return a.isActiveNow ? -1 : 1;
    if (b.edits !== a.edits) return b.edits - a.edits;
    const scoreB = b.reads + b.searches + b.blocks;
    const scoreA = a.reads + a.searches + a.blocks;
    if (scoreB !== scoreA) return scoreB - scoreA;
    return a.module.localeCompare(b.module);
  });
  for (const mod of modules) {
    mod.files.sort((a, b) => b.edits - a.edits || b.reads - a.reads || a.path.localeCompare(b.path));
  }

  const totals: SessionTraceTotals = {
    turnCount: turns.length,
    modelSteps: turns.reduce((acc, t) => acc + (t.steps.length > 0 ? t.steps.length : 1), 0),
    totalDurationMs: turns.reduce((acc, t) => acc + t.durationMs, 0),
    inputTokens: turns.reduce((acc, t) => acc + t.inputTokens, 0),
    outputTokens: turns.reduce((acc, t) => acc + t.outputTokens, 0),
    toolCalls: turns.reduce(
      (acc, t) =>
        acc + t.rootTools.reduce((s, rt) => s + 1 + rt.children.length, 0),
      0,
    ),
    subagentRuns: turns.reduce(
      (acc, t) => acc + t.rootTools.filter((rt) => rt.record.name === "task").length,
      0,
    ),
    filesRead: filesReadCount,
    filesEdited: filesEditedCount,
    guardrailBlocks: turns.reduce((acc, t) => acc + t.guardrails.length, 0),
  };

  return {
    isStreaming: Boolean(streamingDraft),
    totals,
    modules,
    turns,
  };
}

export function formatDurationCompact(ms: number): string {
  if (ms <= 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

const EXPLORATION_TOOL_NAMES = new Set<string>([
  "ls",
  "list_files",
  "glob",
  "find_files",
  "grep",
  "search",
  "search_files",
  "read_file",
  "view_file",
]);

const VERIFY_COMMAND_PATTERN =
  /\b(pytest|vitest|jest|ruff|eslint|tsc|typecheck|npm\s+test|npm\s+run\s+(?:build|test|typecheck|lint)|astryx\s+doctor|cargo\s+test|go\s+test|unittest|playwright)\b/i;

function isToolInFlight(tc: ToolCallRecord): boolean {
  return tc.status === "running" || tc.status === "pending";
}

function toolToTrailStatus(tc: ToolCallRecord): TrailStatus {
  if (isToolInFlight(tc)) return "active";
  if (tc.status === "error" || tc.status === "cancelled") return "blocked";
  return "done";
}

function isVerificationExecuteCall(tc: ToolCallRecord): boolean {
  if (tc.name !== "execute") return false;
  const cmd = typeof tc.args?.command === "string" ? tc.args.command : "";
  return VERIFY_COMMAND_PATTERN.test(cmd);
}

function collectScopedModules(
  turns: readonly TurnTraceItem[],
  workspacePath: string,
): ModuleActivityCluster[] {
  const fileMap = new Map<string, FileTouchActivity>();
  for (const turn of turns) {
    for (const root of turn.rootTools) {
      recordToolFileActivity(fileMap, root.record, workspacePath);
      for (const child of root.children) {
        recordToolFileActivity(fileMap, child, workspacePath);
      }
    }
    for (const cf of turn.changedFiles) {
      const norm = normalizeWorkspaceRelPath(cf, workspacePath);
      if (norm && !fileMap.has(norm)) {
        recordFileTouch(fileMap, norm, workspacePath, "edit", false);
      }
    }
  }

  const clusterMap = new Map<string, ModuleActivityCluster>();
  for (const fileAct of fileMap.values()) {
    let cluster = clusterMap.get(fileAct.module);
    if (!cluster) {
      cluster = {
        module: fileAct.module,
        reads: 0,
        searches: 0,
        edits: 0,
        blocks: 0,
        isActiveNow: false,
        files: [],
      };
      clusterMap.set(fileAct.module, cluster);
    }
    cluster.reads += fileAct.reads;
    cluster.searches += fileAct.searches;
    cluster.edits += fileAct.edits;
    cluster.blocks += fileAct.blocks;
    if (fileAct.isActiveNow) cluster.isActiveNow = true;
    cluster.files.push(fileAct);
  }

  const modules = [...clusterMap.values()].sort((a, b) => {
    if (a.isActiveNow !== b.isActiveNow) return a.isActiveNow ? -1 : 1;
    if (b.edits !== a.edits) return b.edits - a.edits;
    const scoreB = b.reads + b.searches + b.blocks;
    const scoreA = a.reads + a.searches + a.blocks;
    if (scoreB !== scoreA) return scoreB - scoreA;
    return a.module.localeCompare(b.module);
  });
  for (const mod of modules) {
    mod.files.sort((a, b) => b.edits - a.edits || b.reads - a.reads || a.path.localeCompare(b.path));
  }
  return modules;
}

export interface AgentTrailBoardOptions {
  hasStreamingContent?: boolean;
  streamError?: string | null;
}

export function toToolInspectPayload(
  tc: ToolCallRecord,
  workspacePath: string,
  turnIndex?: number,
): Extract<TrailInspectPayload, { kind: "tool" }> {
  const args = tc.args ?? {};
  const command = typeof args.command === "string" ? scrubTraceText(args.command) : undefined;
  return {
    kind: "tool",
    turnIndex,
    toolName: tc.name,
    status: tc.status,
    targetSummary: summarizeToolTarget(tc, workspacePath),
    command,
    argsJson: scrubArgsJson(args),
    output: scrubTraceText(tc.output || ""),
    durationMs: tc.duration_ms ?? null,
    subagent: tc.subagent ?? null,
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
  const trimmedErr = streamError?.trim();
  if (trimmedErr) {
    issues.push({
      kind: "stream_error",
      errorMessage: scrubTraceText(trimmedErr),
      mode: mode.toUpperCase(),
      userPrompt: latestTurn?.userPrompt ?? "",
    });
  }

  const seenToolIds = new Set<string>();
  for (const turn of summary.turns) {
    for (const g of turn.guardrails) {
      issues.push({
        kind: "guardrail",
        turnIndex: turn.turnIndex,
        guardrailKind: g.kind,
        toolName: g.toolName,
        reason: g.reason,
        command: g.command,
        argsJson: scrubArgsJson(g.args),
        fullOutput: g.fullOutput,
        durationMs: g.durationMs ?? null,
      });
      if (g.toolCallId) {
        seenToolIds.add(g.toolCallId);
      }
    }

    for (const rt of turn.rootTools) {
      if ((rt.record.status === "error" || rt.record.status === "cancelled") && !seenToolIds.has(rt.record.id)) {
        issues.push(toToolInspectPayload(rt.record, workspacePath, turn.turnIndex));
        seenToolIds.add(rt.record.id);
      }
      for (const child of rt.children) {
        if ((child.status === "error" || child.status === "cancelled") && !seenToolIds.has(child.id)) {
          issues.push(toToolInspectPayload(child, workspacePath, turn.turnIndex));
          seenToolIds.add(child.id);
        }
      }
    }
  }
  return issues;
}

export function buildAgentTrailBoard(
  summary: SessionTraceSummary,
  session: Session | null,
  workspaceInfo: WorkspaceInfo | null,
  mode: RunMode = "ask",
  scope: "all" | "latest" = "all",
  options: AgentTrailBoardOptions = {},
): TrailBoard {
  const workspacePath = session?.workspace_path ?? workspaceInfo?.path ?? "";
  const project = workspaceInfo?.name ?? session?.workspace_path?.split("/").pop() ?? "Anvil Workspace";
  const branch = workspaceInfo?.branch ?? "";

  const scopedTurns =
    scope === "latest" && summary.turns.length > 0
      ? [summary.turns[summary.turns.length - 1]]
      : summary.turns;
  const scopedModules =
    scope === "latest" && summary.turns.length > 1
      ? collectScopedModules(scopedTurns, workspacePath)
      : summary.modules;

  const isLive = scopedTurns.some((t) => t.isStreaming);
  const allRootTools = scopedTurns.flatMap((t) =>
    t.rootTools.map((rt) => ({ turnIndex: t.turnIndex, rt })),
  );
  const allSteps = scopedTurns.flatMap((t) =>
    t.steps.map((step) => ({ turn: t, step })),
  );
  const allGuardrails = scopedTurns.flatMap((t) =>
    t.guardrails.map((g, idx) => ({ turnIndex: t.turnIndex, idx, g })),
  );

  let activeTool: { name: string; target: string } | null = null;
  for (const { rt } of allRootTools) {
    for (const child of rt.children) {
      if (isToolInFlight(child)) {
        activeTool = { name: child.name, target: summarizeToolTarget(child, workspacePath) };
      }
    }
    if (isToolInFlight(rt.record)) {
      activeTool = {
        name: rt.record.name,
        target: rt.targetSummary,
      };
    }
  }

  const scopedInTokens = scopedTurns.reduce((acc, t) => acc + t.inputTokens, 0);
  const scopedOutTokens = scopedTurns.reduce((acc, t) => acc + t.outputTokens, 0);
  const scopedDurationMs = scopedTurns.reduce((acc, t) => acc + t.durationMs, 0);
  const scopedStepCount = scopedTurns.reduce(
    (acc, t) => acc + (t.steps.length > 0 ? t.steps.length : 1),
    0,
  );
  const tokenLabel =
    scopedInTokens + scopedOutTokens > 0
      ? `${scopedInTokens.toLocaleString()} in / ${scopedOutTokens.toLocaleString()} out tok`
      : undefined;

  const components: TrailComponentNode[] = [];
  const tasks: TrailTaskItem[] = [];

  // Column 0: Prompt & Context Gate
  const hasTurns = scopedTurns.length > 0;
  components.push({
    id: "stage-ingress",
    col: 0,
    kicker: "SessionService · CompositeBackend",
    title: "Prompt & Context Gate",
    meta: hasTurns
      ? `${scopedTurns.length} ${scopedTurns.length === 1 ? "turn" : "turns"} · ${mode.toUpperCase()} mode`
      : `Standby · ${mode.toUpperCase()} mode`,
    status: hasTurns ? "done" : "pending",
    progressPct: hasTurns ? 100 : 0,
    hasBar: true,
    needs: [],
    recentFiles: [],
    footerHint: `${project}${branch ? ` (${branch})` : ""}`,
  });

  if (hasTurns) {
    scopedTurns.forEach((turn) => {
      tasks.push({
        id: `ingress-turn-${turn.turnIndex}`,
        parent: "stage-ingress",
        title: turn.userPrompt ? turn.userPrompt.slice(0, 64) : `Turn ${turn.turnIndex}`,
        detail: turn.userPrompt || undefined,
        badge: turn.checkpointId ? `ckpt ${turn.checkpointId.slice(0, 8)}` : mode.toUpperCase(),
        durationLabel: turn.durationMs > 0 ? formatDurationCompact(turn.durationMs) : undefined,
        status: turn.isStreaming ? "active" : "done",
        inspect: {
          kind: "prompt",
          turnIndex: turn.turnIndex,
          mode: mode.toUpperCase(),
          userPrompt: turn.userPrompt,
          checkpointId: turn.checkpointId,
        },
      });
    });
  } else {
    tasks.push({
      id: "ingress-idle",
      parent: "stage-ingress",
      title: `Ready in ${mode.toUpperCase()} mode`,
      badge: branch || "workspace",
      status: "pending",
      inspect: {
        kind: "prompt",
        mode: mode.toUpperCase(),
        userPrompt: "",
      },
    });
  }

  // Column 1a: Explore Codebase
  const exploreCalls = allRootTools.filter(({ rt }) =>
    EXPLORATION_TOOL_NAMES.has(rt.record.name.toLowerCase()),
  );
  const exploreRunning = exploreCalls.some(({ rt }) => isToolInFlight(rt.record));
  const exploreErrored = exploreCalls.some(({ rt }) => rt.record.status === "error");
  const exploreDoneCount = exploreCalls.filter(({ rt }) => !isToolInFlight(rt.record)).length;
  const exploreStatus: TrailStatus = exploreRunning
    ? "active"
    : exploreErrored
      ? "blocked"
      : exploreCalls.length > 0
        ? "done"
        : "pending";

  components.push({
    id: "stage-explore",
    col: 1,
    kicker: "FilesystemBackend · ls / glob / grep / read",
    title: "Explore Codebase",
    meta:
      exploreCalls.length > 0
        ? `${exploreDoneCount} of ${exploreCalls.length} reads/searches`
        : hasTurns
          ? "0 root discovery calls"
          : "Read-only repo inspection",
    status: exploreStatus,
    activeWord: exploreRunning ? "Exploring" : undefined,
    progressPct:
      exploreCalls.length > 0 ? Math.round((exploreDoneCount / exploreCalls.length) * 100) : 0,
    hasBar: true,
    needs: ["stage-ingress"],
    recentFiles: [],
  });

  if (exploreCalls.length > 0) {
    exploreCalls.slice(-10).forEach(({ turnIndex, rt }, idx) => {
      tasks.push({
        id: `explore-${idx}-${rt.record.id || idx}`,
        parent: "stage-explore",
        title: `${rt.record.name} · ${rt.targetSummary}`,
        durationLabel:
          rt.record.duration_ms != null ? formatDurationCompact(rt.record.duration_ms) : undefined,
        status: toolToTrailStatus(rt.record),
        inspect: toToolInspectPayload(rt.record, workspacePath, turnIndex),
      });
    });
  } else {
    tasks.push({
      id: "explore-empty",
      parent: "stage-explore",
      title: "Awaiting ls / grep / read_file calls",
      status: "pending",
    });
  }

  // Column 1b: Model Reasoning & Plan
  const trimmedStreamError = options.streamError?.trim() || "";
  const anyTodoRunning = allRootTools.some(
    ({ rt }) => rt.record.name === "write_todos" && isToolInFlight(rt.record),
  );
  const executeCalls = allRootTools.filter(({ rt }) => rt.record.name === "execute");
  const verifyRunning = executeCalls.some(({ rt }) => isToolInFlight(rt.record));
  const reasonRunning =
    isLive && ((activeTool === null && !options.hasStreamingContent) || anyTodoRunning);
  const reasonStatus: TrailStatus = trimmedStreamError
    ? "blocked"
    : reasonRunning
      ? "active"
      : hasTurns
        ? "done"
        : "pending";

  components.push({
    id: "stage-reason",
    col: 1,
    kicker: "ReasoningChatOpenAI · Inference Loop",
    title: "Model Reasoning & Plan",
    meta:
      trimmedStreamError
        ? scrubTraceText(trimmedStreamError).slice(0, 48)
        : allSteps.length > 0
          ? `${allSteps.length} ${allSteps.length === 1 ? "step" : "steps"}${tokenLabel ? ` · ${tokenLabel}` : ""}`
          : hasTurns
            ? `${scopedStepCount} inference pass`
            : "Thinking · Tool orchestration",
    status: reasonStatus,
    activeWord: trimmedStreamError ? "Error" : reasonRunning ? "Thinking" : undefined,
    progressPct: reasonStatus === "done" || reasonStatus === "blocked" ? 100 : reasonRunning ? 60 : 0,
    hasBar: true,
    needs: ["stage-ingress"],
    links: ["stage-explore"],
    recentFiles: [],
  });

  if (allSteps.length > 0) {
    allSteps.slice(-10).forEach(({ turn, step }, idx) => {
      const toolsLabel =
        step.tool_names.length > 0 ? step.tool_names.join(", ") : "final response";
      const prefix = step.subagent ? `[${step.subagent}] ` : "";
      const tokBadge =
        step.input_tokens + step.output_tokens > 0
          ? `${step.input_tokens + step.output_tokens} tok`
          : step.has_thinking
            ? "think"
            : undefined;
      tasks.push({
        id: `reason-${turn.turnIndex}-${step.step_index}-${idx}`,
        parent: "stage-reason",
        title: `${prefix}Step ${step.step_index} → ${toolsLabel}`,
        badge: tokBadge,
        durationLabel:
          step.duration_ms > 0 ? formatDurationCompact(step.duration_ms) : undefined,
        status: reasonRunning && idx === allSteps.length - 1 ? "active" : "done",
        inspect: {
          kind: "reasoning",
          turnIndex: turn.turnIndex,
          stepIndex: step.step_index,
          thinking: turn.thinking,
          assistantContent: turn.assistantContent,
          userPrompt: turn.userPrompt,
          inputTokens: step.input_tokens,
          outputTokens: step.output_tokens,
          durationMs: step.duration_ms,
          toolNames: [...step.tool_names],
          subagent: step.subagent ?? null,
        },
      });
    });
  } else {
    const lastScopedTurn = scopedTurns[scopedTurns.length - 1] ?? null;
    tasks.push({
      id: "reason-empty",
      parent: "stage-reason",
      title: hasTurns ? "Single-pass tool invocation" : "Awaiting model inference",
      status: hasTurns ? "done" : "pending",
      ...(lastScopedTurn
        ? {
            inspect: {
              kind: "reasoning" as const,
              turnIndex: lastScopedTurn.turnIndex,
              thinking: lastScopedTurn.thinking,
              assistantContent: lastScopedTurn.assistantContent,
              userPrompt: lastScopedTurn.userPrompt,
              inputTokens: lastScopedTurn.inputTokens,
              outputTokens: lastScopedTurn.outputTokens,
              durationMs: lastScopedTurn.durationMs,
              toolNames: [],
            },
          }
        : {}),
    });
  }

  if (trimmedStreamError) {
    const lastScopedTurn = scopedTurns[scopedTurns.length - 1] ?? null;
    const cleanErr = scrubTraceText(trimmedStreamError);
    tasks.push({
      id: "reason-stream-error",
      parent: "stage-reason",
      title: `[StreamError] ${cleanErr.slice(0, 44)}`,
      detail: cleanErr,
      badge: "Error",
      status: "blocked",
      inspect: {
        kind: "stream_error",
        errorMessage: cleanErr,
        mode: mode.toUpperCase(),
        userPrompt: lastScopedTurn?.userPrompt ?? "",
      },
    });
  }

  // Column 2: Dynamic Subagent Cards + Middleware & ShellGuard
  const subagentGroups = new Map<
    string,
    { type: string; runs: Array<{ turnIndex: number; rt: NestedToolCallNode }>; running: boolean; errored: boolean }
  >();
  for (const { turnIndex, rt } of allRootTools) {
    if (rt.record.name !== "task") continue;
    const rawType =
      typeof rt.record.args?.subagent_type === "string"
        ? rt.record.args.subagent_type.trim()
        : "subagent";
    const key = rawType || "subagent";
    let group = subagentGroups.get(key);
    if (!group) {
      group = { type: key, runs: [], running: false, errored: false };
      subagentGroups.set(key, group);
    }
    group.runs.push({ turnIndex, rt });
    if (isToolInFlight(rt.record) || rt.children.some(isToolInFlight)) {
      group.running = true;
    } else if (rt.record.status === "error") {
      group.errored = true;
    }
  }

  const subagentNodeIds: string[] = [];
  let subGroupIdx = 0;
  for (const group of [...subagentGroups.values()].slice(0, 4)) {
    const nodeId = `sub-${subGroupIdx++}`;
    subagentNodeIds.push(nodeId);
    const totalChildCalls = group.runs.reduce((acc, r) => acc + r.rt.children.length, 0);
    const doneRuns = group.runs.filter(
      (r) => !isToolInFlight(r.rt.record) && !r.rt.children.some(isToolInFlight),
    ).length;
    const status: TrailStatus = group.running
      ? "active"
      : group.errored
        ? "blocked"
        : "done";

    components.push({
      id: nodeId,
      col: 2,
      kicker: "Isolated Subagent · stateless_per_call",
      title: `Subagent: ${group.type}`,
      meta: `${doneRuns} of ${group.runs.length} runs · ${totalChildCalls} child calls`,
      status,
      activeWord: group.running ? "Delegating" : undefined,
      progressPct:
        group.runs.length > 0 ? Math.round((doneRuns / group.runs.length) * 100) : 0,
      hasBar: true,
      needs: ["stage-explore", "stage-reason"],
      recentFiles: [],
    });

    group.runs.forEach(({ turnIndex, rt }, runIdx) => {
      const desc =
        typeof rt.record.args?.description === "string" && rt.record.args.description.trim()
          ? rt.record.args.description.trim()
          : rt.targetSummary;
      tasks.push({
        id: `${nodeId}-run-${runIdx}`,
        parent: nodeId,
        title: scrubTraceText(desc),
        durationLabel:
          rt.record.duration_ms != null ? formatDurationCompact(rt.record.duration_ms) : undefined,
        status: isToolInFlight(rt.record)
          ? "active"
          : rt.record.status === "error"
            ? "blocked"
            : "done",
        inspect: {
          kind: "subagent",
          turnIndex,
          subagentType: group.type,
          description: scrubTraceText(desc),
          argsJson: scrubArgsJson(rt.record.args),
          output: scrubTraceText(rt.record.output || ""),
          status: rt.record.status,
          durationMs: rt.record.duration_ms ?? null,
          childCalls: rt.children.map((child) => ({
            id: child.id,
            name: child.name,
            status: child.status,
            target: summarizeToolTarget(child, workspacePath),
            argsJson: scrubArgsJson(child.args),
            output: scrubTraceText(child.output || ""),
            durationMs: child.duration_ms ?? null,
          })),
        },
      });
      rt.children.slice(0, 6).forEach((child, cIdx) => {
        tasks.push({
          id: `${nodeId}-child-${runIdx}-${cIdx}`,
          parent: nodeId,
          title: `↳ ${child.name} · ${summarizeToolTarget(child, workspacePath)}`,
          durationLabel:
            child.duration_ms != null ? formatDurationCompact(child.duration_ms) : undefined,
          status: toolToTrailStatus(child),
          inspect: toToolInspectPayload(child, workspacePath, turnIndex),
        });
      });
    });
  }

  // Guardrail card at col 2
  const hasToolsRan = allRootTools.length > 0;
  const guardStatus: TrailStatus =
    allGuardrails.length > 0 ? (isLive ? "active" : "blocked") : hasToolsRan ? "done" : "pending";
  components.push({
    id: "stage-guard",
    col: 2,
    kicker: "tree-sitter-bash · CJKGuard · PlanGate",
    title: "Middleware & ShellGuard",
    meta:
      allGuardrails.length > 0
        ? `${allGuardrails.length} ${allGuardrails.length === 1 ? "intervention" : "interventions"}`
        : hasToolsRan
          ? "All checks clean"
          : "Runtime safety policy",
    status: guardStatus,
    activeWord: guardStatus === "active" ? "Self-Correcting" : undefined,
    progressPct: allGuardrails.length > 0 ? 100 : hasToolsRan ? 100 : 0,
    hasBar: true,
    needs: ["stage-reason"],
    links: subagentNodeIds.length > 0 ? [subagentNodeIds[subagentNodeIds.length - 1]] : undefined,
    recentFiles: [],
  });

  if (allGuardrails.length > 0) {
    allGuardrails.forEach(({ turnIndex, idx, g }) => {
      tasks.push({
        id: `guard-${turnIndex}-${idx}`,
        parent: "stage-guard",
        title: `[${g.kind}] ${g.toolName}`,
        detail: g.reason,
        badge: "Blocked",
        status: "blocked",
        inspect: {
          kind: "guardrail",
          turnIndex,
          guardrailKind: g.kind,
          toolName: g.toolName,
          reason: g.reason,
          command: g.command,
          argsJson: scrubArgsJson(g.args),
          fullOutput: g.fullOutput,
          durationMs: g.durationMs ?? null,
        },
      });
    });
  } else {
    tasks.push({
      id: "guard-clean",
      parent: "stage-guard",
      title: hasToolsRan ? "All safety & path checks passed" : "AST & governance guards armed",
      badge: "Clean",
      status: hasToolsRan ? "done" : "pending",
    });
  }

  // Column 3: Workspace Module Cards (or fallback stage-exec)
  const col3Needs =
    subagentNodeIds.length > 0
      ? [...subagentNodeIds, "stage-guard"]
      : ["stage-explore", "stage-guard"];
  const col3NodeIds: string[] = [];

  const fileToolMap = new Map<string, ToolCallRecord>();
  for (const { rt } of allRootTools) {
    for (const tc of [rt.record, ...rt.children]) {
      const fp =
        typeof tc.args?.file_path === "string"
          ? normalizeWorkspaceRelPath(tc.args.file_path, workspacePath)
          : "";
      if (fp) {
        fileToolMap.set(fp, tc);
      }
    }
  }

  if (scopedModules.length > 0) {
    scopedModules.slice(0, 5).forEach((mod, idx) => {
      const nodeId = `mod-${idx}`;
      col3NodeIds.push(nodeId);
      const readTotal = mod.reads + mod.searches;
      const statsParts: string[] = [];
      if (readTotal > 0) statsParts.push(`${readTotal} read`);
      if (mod.edits > 0) statsParts.push(`${mod.edits} edited`);
      if (mod.blocks > 0) statsParts.push(`${mod.blocks} blocked`);

      const modStatus: TrailStatus = mod.isActiveNow
        ? "active"
        : mod.blocks > 0 && mod.edits === 0
          ? "blocked"
          : "done";

      const recentFiles: TrailRecentFile[] = mod.files.slice(0, 4).map((f) => ({
        file: f.path.split("/").pop() ?? f.path,
        count: f.reads + f.searches + f.edits,
        editable: f.edits > 0,
      }));

      components.push({
        id: nodeId,
        col: 3,
        kicker: "Workspace Module",
        title: mod.module,
        meta: statsParts.join(" · ") || "Touched",
        status: modStatus,
        activeWord: mod.isActiveNow ? (mod.edits > 0 ? "Editing" : "Reading") : undefined,
        progressPct: modStatus === "done" ? 100 : modStatus === "active" ? 65 : 100,
        hasBar: true,
        needs: col3Needs,
        recentFiles,
      });

      mod.files.slice(0, 8).forEach((file, fIdx) => {
        const base = file.path.split("/").pop() ?? file.path;
        const badgeParts: string[] = [];
        if (file.reads + file.searches > 0) badgeParts.push(`R:${file.reads + file.searches}`);
        if (file.edits > 0) badgeParts.push(`W:${file.edits}`);
        if (file.blocks > 0) badgeParts.push(`B:${file.blocks}`);
        const lastTouch = fileToolMap.get(file.path);

        tasks.push({
          id: `${nodeId}-file-${fIdx}`,
          parent: nodeId,
          title: base,
          detail: file.path !== base ? file.path : undefined,
          badge: file.edits > 0 ? `${badgeParts.join(" ")} · Diff` : badgeParts.join(" "),
          status: file.isActiveNow
            ? "active"
            : file.blocks > 0 && file.edits === 0
              ? "blocked"
              : "done",
          filePath: file.path,
          editable: file.edits > 0,
          inspect: lastTouch
            ? {
                ...toToolInspectPayload(lastTouch, workspacePath),
                filePath: file.path,
                editable: file.edits > 0,
              }
            : {
                kind: "tool",
                toolName: file.edits > 0 ? "edit_file" : "read_file",
                status: file.blocks > 0 ? "error" : "success",
                targetSummary: file.path,
                argsJson: scrubArgsJson({ file_path: file.path }),
                output: `${file.path} (${badgeParts.join(", ") || "touched"})`,
                filePath: file.path,
                editable: file.edits > 0,
              },
        });
      });
    });
  } else {
    col3NodeIds.push("stage-exec");
    const hasMutating = allRootTools.some(
      ({ rt }) =>
        rt.record.name === "write_file" ||
        rt.record.name === "edit_file" ||
        rt.record.name === "delete",
    );
    const execActive = allRootTools.some(
      ({ rt }) =>
        (rt.record.name === "write_file" ||
          rt.record.name === "edit_file" ||
          rt.record.name === "delete" ||
          (rt.record.name === "execute" && !isVerificationExecuteCall(rt.record))) &&
        isToolInFlight(rt.record),
    );
    components.push({
      id: "stage-exec",
      col: 3,
      kicker: "LocalShellBackend · Workspace I/O",
      title: "Workspace Execution",
      meta: hasMutating ? "File mutations applied" : "No file modifications yet",
      status: execActive ? "active" : hasTurns ? "done" : "pending",
      activeWord: execActive ? "Executing" : undefined,
      progressPct: hasTurns ? 100 : 0,
      hasBar: true,
      needs: col3Needs,
      recentFiles: [],
    });
    tasks.push({
      id: "exec-idle",
      parent: "stage-exec",
      title: hasTurns ? "No workspace modules modified" : "Awaiting edits or commands",
      status: hasTurns ? "done" : "pending",
    });
  }

  // Column 4: Verification & Synthesis
  const latestTurn = scopedTurns[scopedTurns.length - 1] ?? null;
  const latestStamp = latestTurn?.verificationStamp ?? null;
  const verifyCommands = executeCalls.filter(({ rt }) => isVerificationExecuteCall(rt.record));
  const otherExecute = executeCalls.filter(({ rt }) => !isVerificationExecuteCall(rt.record));
  const verifyExecCalls = verifyCommands.length > 0 ? verifyCommands : otherExecute;
  const verifyErrored = verifyExecCalls.some(({ rt }) => rt.record.status === "error");
  const synthesizingLive =
    isLive &&
    (verifyRunning ||
      Boolean(options.hasStreamingContent && (hasToolsRan || allSteps.length > 0)));
  const verifyStatus: TrailStatus = synthesizingLive
    ? "active"
    : latestStamp === "failed" || (verifyErrored && !isLive && latestStamp !== "passed")
      ? "blocked"
      : hasTurns && !isLive
        ? "done"
        : "pending";

  components.push({
    id: "stage-verify",
    col: 4,
    kicker: "VerificationMiddleware · Response",
    title: "Verification & Synthesis",
    meta:
      verifyStatus === "active"
        ? verifyRunning
          ? "Running local checks..."
          : "Streaming final response..."
        : latestStamp === "passed"
          ? `Verified · ${formatDurationCompact(scopedDurationMs)}`
          : verifyStatus === "blocked"
            ? "Verification or command failed"
            : hasTurns
              ? `Completed · ${formatDurationCompact(scopedDurationMs)}`
              : "Final gate & answer synthesis",
    status: verifyStatus,
    activeWord: verifyRunning
      ? "Verifying"
      : synthesizingLive
        ? "Synthesizing"
        : undefined,
    progressPct:
      verifyStatus === "done" ? 100 : verifyStatus === "active" ? 75 : verifyStatus === "blocked" ? 100 : 0,
    hasBar: true,
    needs: col3NodeIds,
    recentFiles: [],
  });

  if (verifyExecCalls.length > 0) {
    verifyExecCalls.slice(-6).forEach(({ turnIndex, rt }, idx) => {
      tasks.push({
        id: `verify-cmd-${idx}`,
        parent: "stage-verify",
        title: `execute · ${rt.targetSummary}`,
        badge: rt.record.status === "error" ? "Failed" : "Ran",
        durationLabel:
          rt.record.duration_ms != null ? formatDurationCompact(rt.record.duration_ms) : undefined,
        status: toolToTrailStatus(rt.record),
        inspect: toToolInspectPayload(rt.record, workspacePath, turnIndex),
      });
    });
  }
  if (hasTurns && !isLive && latestTurn) {
    tasks.push({
      id: "verify-summary",
      parent: "stage-verify",
      title:
        latestStamp === "passed"
          ? "Checks verified before completion"
          : latestStamp === "failed"
            ? "Checks failed — review output"
            : "Assistant response finalized",
      badge: latestStamp === "passed" ? "Verified" : undefined,
      durationLabel: scopedDurationMs > 0 ? formatDurationCompact(scopedDurationMs) : undefined,
      status: latestStamp === "failed" ? "blocked" : "done",
      inspect: {
        kind: "reasoning",
        turnIndex: latestTurn.turnIndex,
        thinking: latestTurn.thinking,
        assistantContent: latestTurn.assistantContent,
        userPrompt: latestTurn.userPrompt,
        inputTokens: latestTurn.inputTokens,
        outputTokens: latestTurn.outputTokens,
        durationMs: latestTurn.durationMs,
        toolNames: [],
      },
    });
  } else if (!hasTurns || verifyExecCalls.length === 0) {
    tasks.push({
      id: "verify-idle",
      parent: "stage-verify",
      title: synthesizingLive
        ? "Synthesizing verified response..."
        : "Awaiting final verification & reply",
      status: synthesizingLive ? "active" : "pending",
    });
  }

  const headline = isLive
    ? activeTool
      ? `Running ${activeTool.name}`
      : options.hasStreamingContent
        ? "Streaming final response"
        : "Reasoning & planning next step"
    : latestTurn?.userPrompt
      ? latestTurn.userPrompt
      : hasTurns
        ? "Run complete"
        : "Pipeline standby — send a prompt to watch live execution";

  return {
    project,
    branch,
    components,
    tasks,
    hud: {
      isLive,
      mode: mode.toUpperCase(),
      stepLabel: `${scopedTurns.length} ${scopedTurns.length === 1 ? "turn" : "turns"} · ${scopedStepCount} ${scopedStepCount === 1 ? "step" : "steps"}`,
      durationLabel: formatDurationCompact(scopedDurationMs),
      headline: scrubTraceText(headline),
      activeToolName: activeTool?.name,
      activeToolTarget: activeTool?.target,
      tokenLabel,
    },
  };
}
