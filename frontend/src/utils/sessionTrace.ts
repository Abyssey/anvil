import type {
  ChatMessage,
  ModelStepMetric,
  RunMode,
  Session,
  ToolCallRecord,
  VerificationStamp,
  WorkspaceInfo,
} from "../api/types";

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
  if (output.includes("[Verification Three-Strike Rule]")) {
    return {
      kind: "ThreeStrike",
      toolName: tc.name,
      reason: "Stopped blind retries after 3 consecutive verification failures",
    };
  }
  if (tc.status !== "error") {
    return null;
  }
  const lower = output.toLowerCase();
  if (
    lower.includes("unexpected chinese") ||
    lower.includes("cjk han") ||
    lower.includes("fixed-string matching") ||
    lower.includes("blocked unsafe")
  ) {
    return {
      kind: "LanguageGuard",
      toolName: tc.name,
      reason: scrubTraceText(output.split("\n")[0].slice(0, 120)),
    };
  }
  if (
    lower.includes("command blocked:") ||
    lower.includes("shell command denied") ||
    lower.includes("governance/check file")
  ) {
    return {
      kind: "ShellGuard",
      toolName: tc.name,
      reason: scrubTraceText(output.split("\n")[0].slice(0, 120)),
    };
  }
  if (lower.includes("plan approval required")) {
    return {
      kind: "PlanGate",
      toolName: tc.name,
      reason: scrubTraceText(output.split("\n")[0].slice(0, 120)),
    };
  }
  if (lower.includes("read-only")) {
    return {
      kind: "ReadOnlyGate",
      toolName: tc.name,
      reason: scrubTraceText(output.split("\n")[0].slice(0, 120)),
    };
  }
  return {
    kind: "ToolError",
    toolName: tc.name,
    reason: scrubTraceText(output.split("\n")[0].slice(0, 120) || `${tc.name} returned error`),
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

function escapeMermaidLabel(raw: string): string {
  return raw
    .replace(/["[\]{}<>|`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatDurationCompact(ms: number): string {
  if (ms <= 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function buildTraceMermaidDiagram(
  summary: SessionTraceSummary,
  mode: RunMode = "ask",
): string {
  const { totals, modules, turns } = summary;
  const lines: string[] = ["flowchart TD"];

  const tokPart =
    totals.inputTokens + totals.outputTokens > 0
      ? ` · ${(totals.inputTokens + totals.outputTokens).toLocaleString()} tok`
      : "";
  lines.push(`  USER["User Prompts (${totals.turnCount} turns)"]`);
  lines.push(
    `  HARNESS["Agent Harness (${mode.toUpperCase()} · ${totals.modelSteps} steps${tokPart})"]`,
  );
  lines.push("  USER --> HARNESS");

  const subagentCounts = new Map<string, number>();
  const guardrailCounts = new Map<GuardrailKind, number>();
  for (const t of turns) {
    for (const rt of t.rootTools) {
      if (rt.record.name === "task") {
        const st =
          typeof rt.record.args?.subagent_type === "string"
            ? rt.record.args.subagent_type
            : "subagent";
        subagentCounts.set(st, (subagentCounts.get(st) ?? 0) + 1);
      }
    }
    for (const g of t.guardrails) {
      guardrailCounts.set(g.kind, (guardrailCounts.get(g.kind) ?? 0) + 1);
    }
  }

  let subIdx = 0;
  for (const [subName, count] of subagentCounts.entries()) {
    const nid = `SUB_${subIdx++}`;
    lines.push(`  ${nid}["Subagent: ${escapeMermaidLabel(subName)} (${count}x)"]`);
    lines.push(`  HARNESS --> ${nid}`);
  }

  if (guardrailCounts.size > 0) {
    const parts = [...guardrailCounts.entries()].map(([k, c]) => `${k} ${c}x`).join(", ");
    lines.push(`  GUARD["Guardrails (${escapeMermaidLabel(parts)})"]`);
    lines.push('  HARNESS -.->|"Intercept & Self-Correct"| GUARD');
  }

  const topModules = modules.slice(0, 6);
  topModules.forEach((mod, idx) => {
    const nid = `MOD_${idx}`;
    const stats: string[] = [];
    if (mod.reads + mod.searches > 0) stats.push(`${mod.reads + mod.searches} read`);
    if (mod.edits > 0) stats.push(`${mod.edits} edit`);
    if (mod.blocks > 0) stats.push(`${mod.blocks} blocked`);
    const label = `${escapeMermaidLabel(mod.module)} (${stats.join(" · ") || "touched"})`;
    lines.push(`  ${nid}["${label}"]`);
    if (mod.edits > 0) {
      lines.push(`  HARNESS ==>|"Mutated"| ${nid}`);
    } else {
      lines.push(`  HARNESS -.->|"Inspected"| ${nid}`);
    }
  });

  return lines.join("\n");
}

export function buildLessonsLearnedMarkdown(
  session: Session | null,
  workspaceInfo: WorkspaceInfo | null,
  summary: SessionTraceSummary,
): string {
  const mode = session?.mode ?? "ask";
  const title = scrubTraceText(session?.title ?? "Session Trace");
  const repoName = workspaceInfo?.name ?? session?.workspace_path ?? "workspace";
  const branchLabel = workspaceInfo?.branch ? ` (\`${workspaceInfo.branch}\`)` : "";
  const { totals, modules, turns } = summary;
  const mermaid = buildTraceMermaidDiagram(summary, mode);

  const out: string[] = [
    `# 에이전트 실행 트레이스 & L&L 리포트 — ${title}`,
    "",
    `- **대상 프로젝트**: \`${repoName}\`${branchLabel}`,
    `- **실행 모드**: \`${mode.toUpperCase()}\``,
    "",
    "## 1. 핵심 실행 지표 요약",
    "",
    "| 항목 | 수치 |",
    "| :--- | :--- |",
    `| 총 실행 턴 / 모델 추론 스텝 | ${totals.turnCount} 턴 / ${totals.modelSteps} 스텝 |`,
    `| 누적 토큰 (Input / Output) | ${totals.inputTokens.toLocaleString()} / ${totals.outputTokens.toLocaleString()} |`,
    `| 총 소요 시간 | ${formatDurationCompact(totals.totalDurationMs)} |`,
    `| 도구 실행 / 서브에이전트 위임 | ${totals.toolCalls}회 / ${totals.subagentRuns}회 |`,
    `| 탐색 파일 / 수정 파일 | ${totals.filesRead}개 / ${totals.filesEdited}개 |`,
    `| 미들웨어 가드레일 개입(자가교정) | ${totals.guardrailBlocks}건 |`,
    "",
    "## 2. 런타임 제어 흐름 및 모듈 활동 맵",
    "",
    "```mermaid",
    mermaid,
    "```",
    "",
  ];

  if (modules.length > 0) {
    out.push("## 3. 모듈·디렉터리별 파일 트레일");
    out.push("");
    out.push("| 모듈 경로 | Read / Search | Edited | Blocked | 주요 대상 파일 |");
    out.push("| :--- | :---: | :---: | :---: | :--- |");
    for (const mod of modules) {
      const topFiles = mod.files
        .slice(0, 3)
        .map((f) => `\`${f.path.split("/").pop() ?? f.path}\``)
        .join(", ");
      out.push(
        `| \`${mod.module}\` | ${mod.reads + mod.searches} | ${mod.edits} | ${mod.blocks} | ${topFiles || "-"} |`,
      );
    }
    out.push("");
  }

  if (turns.length > 0) {
    out.push("## 4. 턴별 실행 워터폴 & 가드레일 작동 내역");
    out.push("");
    for (const turn of turns) {
      const stamp = turn.verificationStamp ? ` · 검증: \`${turn.verificationStamp}\`` : "";
      const tokInfo =
        turn.inputTokens + turn.outputTokens > 0
          ? ` · 토큰: ${turn.inputTokens.toLocaleString()} in / ${turn.outputTokens.toLocaleString()} out`
          : "";
      out.push(
        `### Turn ${turn.turnIndex} (${formatDurationCompact(turn.durationMs)}${tokInfo}${stamp})`,
      );
      if (turn.userPrompt) {
        const promptPreview = turn.userPrompt.replace(/\s+/g, " ").slice(0, 100);
        out.push(`- **요청 요약**: ${promptPreview}`);
      }
      if (turn.steps.length > 0) {
        const stepLine = turn.steps
          .map((s) => {
            const tools = s.tool_names.length > 0 ? s.tool_names.join("+") : "final_answer";
            return `Step ${s.step_index} (${formatDurationCompact(s.duration_ms)}, ${tools})`;
          })
          .join(" → ");
        out.push(`- **모델 추론 루프**: ${stepLine}`);
      }
      if (turn.rootTools.length > 0) {
        out.push("- **도구 및 서브에이전트 실행**:");
        for (const rt of turn.rootTools) {
          const dur =
            rt.record.duration_ms != null ? ` (${formatDurationCompact(rt.record.duration_ms)})` : "";
          out.push(
            `  - \`${rt.record.name}\` [${rt.record.status}] — ${rt.targetSummary}${dur}`,
          );
          for (const child of rt.children) {
            const cDur =
              child.duration_ms != null ? ` (${formatDurationCompact(child.duration_ms)})` : "";
            out.push(
              `    - ↳ \`${child.subagent ?? "subagent"}:${child.name}\` — ${summarizeToolTarget(child, session?.workspace_path ?? "")}${cDur}`,
            );
          }
        }
      }
      if (turn.guardrails.length > 0) {
        out.push("- **가드레일 방어 및 자가교정**:");
        for (const g of turn.guardrails) {
          out.push(`  - **[${g.kind}]** \`${g.toolName}\` — ${g.reason}`);
        }
      }
      out.push("");
    }
  }

  return out.join("\n");
}
