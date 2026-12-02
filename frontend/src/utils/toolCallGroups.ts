import type { ChatMessage, ToolCallRecord } from "../api/types";

export const MAX_DERIVED_TURN_DURATION_MS = 24 * 3600 * 1000;

export type ExplorationToolCategory = "list" | "read" | "search";
export type ActivityToolCategory = ExplorationToolCategory | "edit" | "exec" | "todo";
export type ExplorationGroupStatus = "running" | "completed";
export type SubagentRole = "explorer" | "reviewer" | "general";
export type SubagentStatus = "running" | "completed" | "error";

export interface ExplorationGroupBlock {
  kind: "exploration_group";
  id: string;
  calls: readonly ToolCallRecord[];
  status: ExplorationGroupStatus;
  activeLabel: string;
  summaryLabel: string;
  errorCount: number;
}

export interface SingleToolBlock { kind: "single_tool"; id: string; call: ToolCallRecord }
export interface ReviewFindingCounts { important: number; nit: number; preExisting: number }

export interface SubagentRunItem {
  id: string;
  taskCall: ToolCallRecord;
  subagentType: string;
  role: SubagentRole;
  roleLabel: string;
  description: string;
  status: SubagentStatus;
  nestedCalls: readonly ToolCallRecord[];
  activeLabel: string;
  summaryLabel: string;
  output: string;
  durationMs: number | null;
  findingCounts: ReviewFindingCounts | null;
}

export interface SubagentGroupBlock {
  kind: "subagent_group";
  id: string;
  items: readonly SubagentRunItem[];
  isParallel: boolean;
  runningCount: number;
}

export type GroupedToolBlock = ExplorationGroupBlock | SubagentGroupBlock | SingleToolBlock;

export interface GroupToolCallsOptions {
  isStreaming: boolean;
  hasAssistantTextStarted: boolean;
  groupKeyPrefix?: string;
  textSplitIndices?: readonly number[];
}

const READ_TOOLS = new Set(["read_file", "view_file"]);
const SEARCH_TOOLS = new Set(["grep", "glob", "find_files", "search", "search_files"]);
const LIST_TOOLS = new Set(["ls", "list_files"]);
const EDIT_TOOLS = new Set(["edit_file", "write_file", "delete"]);
const EXEC_TOOLS = new Set(["execute", "bash"]);
const TODO_TOOLS = new Set(["write_todos"]);
const SEARCH_ARG_KEYS = ["pattern", "query", "q", "regex", "path", "file_path"] as const;
const DEFAULT_ARG_KEYS = ["file_path", "path", "command", "subagent_type", "pattern", "query", "dir", "directory"] as const;

const normTool = (name: string): string => name.trim().toLowerCase();
const isInProgress = (call: ToolCallRecord): boolean => call.status === "running" || call.status === "pending";
const isErrored = (call: ToolCallRecord): boolean => call.status === "error" || call.status === "cancelled";
const truncate = (v: string, max: number): string => (v.length <= max ? v : `${v.slice(0, Math.max(1, max - 1))}…`);
const fileBasename = (raw: string | undefined): string =>
  raw ? (raw.trim().replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).pop() ?? "") : "";

export function getExplorationToolCategory(name: string): ExplorationToolCategory | null {
  const n = normTool(name);
  if (READ_TOOLS.has(n)) return "read";
  if (SEARCH_TOOLS.has(n)) return "search";
  if (LIST_TOOLS.has(n)) return "list";
  return null;
}

export function getActivityToolCategory(name: string): ActivityToolCategory | null {
  const exp = getExplorationToolCategory(name);
  if (exp) return exp;
  const n = normTool(name);
  if (EDIT_TOOLS.has(n)) return "edit";
  if (EXEC_TOOLS.has(n)) return "exec";
  if (TODO_TOOLS.has(n)) return "todo";
  return null;
}

export const isReadExplorationTool = (name: string): boolean => getExplorationToolCategory(name) !== null;
export const isGroupedActivityTool = (name: string): boolean => getActivityToolCategory(name) !== null;

function firstStr(args: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const k of keys) {
    const val = args[k];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return undefined;
}

function formatDirLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/" || trimmed.length <= 44) return trimmed;
  const parts = trimmed.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  return parts.length >= 2 ? `…/${parts.slice(-2).join("/")}` : truncate(trimmed, 44);
}

export function formatToolTarget(args: Record<string, unknown>, toolName?: string): string | undefined {
  if (toolName && TODO_TOOLS.has(normTool(toolName)) && Array.isArray(args.todos)) {
    return `${args.todos.length}개 항목`;
  }
  return firstStr(args, toolName && getExplorationToolCategory(toolName) === "search" ? SEARCH_ARG_KEYS : DEFAULT_ARG_KEYS);
}

export function formatExplorationLiveStatus(calls: readonly ToolCallRecord[]): string {
  if (calls.length === 0) return "코드베이스 탐색 중...";
  const target = [...calls].reverse().find(isInProgress) ?? calls[calls.length - 1];
  const cat = getActivityToolCategory(target.name);
  if (cat === "read") {
    const base = fileBasename(firstStr(target.args, ["file_path", "path", "file", "target"]));
    return base ? `${truncate(base, 44)} 읽는 중...` : "파일 읽는 중...";
  }
  if (cat === "search") {
    const pat = firstStr(target.args, ["pattern", "query", "q", "regex"]);
    if (pat) return `"${truncate(pat, 40)}" 검색 중...`;
    const sp = firstStr(target.args, ["path", "dir", "directory"]);
    return sp ? `${formatDirLabel(sp)} 검색 중...` : "코드 검색 중...";
  }
  if (cat === "list") {
    const dp = firstStr(target.args, ["path", "dir", "directory", "file_path"]);
    return dp ? `${formatDirLabel(dp)} 탐색 중...` : "폴더 탐색 중...";
  }
  if (cat === "edit") {
    const base = fileBasename(firstStr(target.args, ["file_path", "path", "file", "target"]));
    return base ? `${truncate(base, 44)} 수정 중...` : "파일 수정 중...";
  }
  if (cat === "exec") {
    const cmd = firstStr(target.args, ["command", "cmd"])?.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    return cmd ? `${truncate(cmd, 44)} 실행 중...` : "명령 실행 중...";
  }
  if (cat === "todo") return "작업 목록 갱신 중...";
  return "코드베이스 탐색 중...";
}

export function formatExplorationSummary(calls: readonly ToolCallRecord[]): string {
  let lists = 0, reads = 0, searches = 0, edits = 0, execs = 0, todos = 0;
  for (const c of calls) {
    const cat = getActivityToolCategory(c.name);
    if (cat === "list") lists += 1;
    else if (cat === "read") reads += 1;
    else if (cat === "search") searches += 1;
    else if (cat === "edit") edits += 1;
    else if (cat === "exec") execs += 1;
    else if (cat === "todo") todos += 1;
  }
  const parts = [
    lists > 0 ? `폴더 ${lists}개 탐색` : "",
    reads > 0 ? `파일 ${reads}개 읽음` : "",
    searches > 0 ? `검색 ${searches}회` : "",
    edits > 0 ? `파일 ${edits}개 수정` : "",
    execs > 0 ? `명령 ${execs}회 실행` : "",
    todos > 0 ? `할 일 ${todos}회 갱신` : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : `탐색 ${calls.length}회`;
}

const stableCallToken = (call: ToolCallRecord, index: number): string =>
  call.id.trim() || `${normTool(call.name) || "tool"}-${index}`;

export const parseReviewFindingCounts = (output: string): ReviewFindingCounts => ({
  important: (output.match(/\[\s*important\s*\]/gi) ?? []).length,
  nit: (output.match(/\[\s*nit\s*\]/gi) ?? []).length,
  preExisting: (output.match(/\[\s*pre-existing\s*\]/gi) ?? []).length,
});

const ROLE_META: Record<SubagentRole, { fallbackDesc: string; activeMsg: string }> = {
  reviewer: { fallbackDesc: "독립 코드 리뷰 수행", activeMsg: "독립 컨텍스트에서 변경 코드 검토 중..." },
  explorer: { fallbackDesc: "코드베이스 탐색 수행", activeMsg: "독립 컨텍스트에서 코드베이스 탐색 중..." },
  general: { fallbackDesc: "위임 작업 수행", activeMsg: "독립 컨텍스트에서 작업 수행 중..." },
};

function buildSubagentRunItem(
  taskCall: ToolCallRecord,
  taskIndex: number,
  nestedCalls: readonly ToolCallRecord[],
  options: GroupToolCallsOptions,
  prefix: string,
): SubagentRunItem {
  const subagentType = firstStr(taskCall.args, ["subagent_type", "agent", "type"]) ?? "subagent";
  const lowered = subagentType.trim().toLowerCase();
  const role: SubagentRole = lowered === "reviewer" ? "reviewer" : lowered === "explorer" ? "explorer" : "general";
  const roleLabel = role === "reviewer" ? "Code Reviewer" : role === "explorer" ? "Explorer" : (subagentType.trim() || "Subagent");
  const rawDesc = firstStr(taskCall.args, ["description", "prompt", "task"]);
  const firstLine = rawDesc?.split(/\r?\n/).map((l) => l.replace(/^#+\s*/, "").trim()).find(Boolean);
  const description = firstLine ? truncate(firstLine, 84) : ROLE_META[role].fallbackDesc;

  const isError = taskCall.status === "error" || taskCall.status === "cancelled";
  const isRunning = options.isStreaming && (isInProgress(taskCall) || nestedCalls.some(isInProgress));
  const status: SubagentStatus = isError ? "error" : isRunning ? "running" : "completed";
  const durationMs = typeof taskCall.duration_ms === "number" && Number.isFinite(taskCall.duration_ms) && taskCall.duration_ms >= 0 ? taskCall.duration_ms : null;

  const activeLabel = nestedCalls.length > 0
    ? `${formatExplorationLiveStatus(nestedCalls)} · 도구 ${nestedCalls.length}회 호출`
    : ROLE_META[role].activeMsg;

  const expCalls = nestedCalls.filter((c) => isReadExplorationTool(c.name));
  const toolClause = nestedCalls.length === 0
    ? "도구 호출 없음"
    : expCalls.length > 0
      ? `도구 ${nestedCalls.length}회 사용 (${formatExplorationSummary(expCalls)})`
      : `도구 ${nestedCalls.length}회 사용`;
  const summaryLabel = `${status === "error" ? "실패" : "완료"} · ${toolClause}${durationMs !== null ? ` · ${formatCompactDuration(durationMs)}` : ""}`;
  const output = taskCall.output ?? "";

  return {
    id: `${prefix}:subagent-item:${taskIndex}:${stableCallToken(taskCall, taskIndex)}`,
    taskCall, subagentType, role, roleLabel, description, status, nestedCalls,
    activeLabel, summaryLabel, output, durationMs,
    findingCounts: role === "reviewer" && output.trim() ? parseReviewFindingCounts(output) : null,
  };
}

export function groupToolCalls(records: readonly ToolCallRecord[], options: GroupToolCallsOptions): GroupedToolBlock[] {
  if (records.length === 0) return [];
  const prefix = options.groupKeyPrefix?.trim() || "turn";
  const splitSet = new Set<number>(options.textSplitIndices ?? []);
  const blocks: GroupedToolBlock[] = [];
  const taskIndices: number[] = [];
  const taskIndexById = new Map<string, number>();

  records.forEach((call, i) => {
    if (normTool(call.name) === "task" && !call.parent_id) {
      taskIndices.push(i);
      if (call.id.trim()) taskIndexById.set(call.id.trim(), i);
    }
  });

  const childrenByTask = new Map<number, ToolCallRecord[]>(taskIndices.map((i) => [i, []]));
  const consumed = new Set<number>();
  if (taskIndices.length > 0) {
    records.forEach((call, i) => {
      if (childrenByTask.has(i)) return;
      const pid = call.parent_id?.trim();
      if (pid && taskIndexById.has(pid)) {
        childrenByTask.get(taskIndexById.get(pid)!)?.push(call);
        consumed.add(i);
      } else if (!pid && call.subagent) {
        const preceding = taskIndices.filter((t) => t < i);
        if (preceding.length > 0) {
          const sub = call.subagent.trim().toLowerCase();
          const owner = [...preceding].reverse().find((t) => firstStr(records[t].args, ["subagent_type"])?.toLowerCase() === sub) ?? preceding[preceding.length - 1];
          childrenByTask.get(owner)?.push(call);
          consumed.add(i);
        }
      }
    });
  }

  let expBuf: ToolCallRecord[] = [];
  let expStart = -1;
  let subBuf: SubagentRunItem[] = [];
  let subStart = -1;

  const flushExp = (trailing: boolean) => {
    if (expBuf.length === 0) return;
    const calls = expBuf.slice();
    const idx = expStart;
    expBuf = [];
    expStart = -1;
    blocks.push({
      kind: "exploration_group",
      id: `${prefix}:exploration:${idx}:${stableCallToken(calls[0], idx)}`,
      calls,
      status: trailing && options.isStreaming && !options.hasAssistantTextStarted && calls.some(isInProgress) ? "running" : "completed",
      activeLabel: formatExplorationLiveStatus(calls),
      summaryLabel: formatExplorationSummary(calls),
      errorCount: calls.filter(isErrored).length,
    });
  };

  const flushSub = () => {
    if (subBuf.length === 0) return;
    const items = subBuf.slice();
    const idx = subStart;
    subBuf = [];
    subStart = -1;
    blocks.push({
      kind: "subagent_group",
      id: `${prefix}:subagent:${idx}:${items[0].taskCall.id || idx}`,
      items,
      isParallel: items.length > 1,
      runningCount: items.filter((it) => it.status === "running").length,
    });
  };

  records.forEach((call, i) => {
    if (splitSet.has(i)) { flushExp(false); flushSub(); }
    if (consumed.has(i)) return;
    if (childrenByTask.has(i)) {
      flushExp(false);
      if (subBuf.length === 0) subStart = i;
      subBuf.push(buildSubagentRunItem(call, i, childrenByTask.get(i) ?? [], options, prefix));
    } else if (isGroupedActivityTool(call.name)) {
      flushSub();
      if (expBuf.length === 0) expStart = i;
      expBuf.push(call);
    } else {
      flushExp(false);
      flushSub();
      blocks.push({ kind: "single_tool", id: `${prefix}:tool:${i}:${stableCallToken(call, i)}`, call });
    }
  });

  flushExp(true);
  flushSub();
  return blocks;
}

function formatCompactDuration(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (safe < 1000) return "<1s";
  const sec = Math.floor(safe / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h > 0 ? `${h}h` : "", m > 0 ? `${m}m` : "", s > 0 ? `${s}s` : ""].filter(Boolean).join(" ");
}

export const formatWorkedDuration = (ms: number): string => `Worked for ${formatCompactDuration(ms)}`;
export const formatWorkingDuration = (ms: number): string => `Working · ${formatCompactDuration(ms)}`;

export function computeAssistantTurnDurationMs(
  messages: readonly ChatMessage[],
  assistantIndex: number,
  recordedDurationsMs?: Readonly<Record<string, number>>,
): number | null {
  const msg = messages[assistantIndex];
  if (!msg || msg.role !== "assistant") return null;
  const rec = recordedDurationsMs?.[msg.id];
  if (typeof rec === "number" && Number.isFinite(rec) && rec >= 0) return rec;
  const prev = assistantIndex > 0 ? messages[assistantIndex - 1] : undefined;
  if (!prev || prev.role !== "user") return null;
  const delta = Date.parse(msg.created_at) - Date.parse(prev.created_at);
  return Number.isFinite(delta) && delta >= 0 && delta < MAX_DERIVED_TURN_DURATION_MS ? delta : null;
}
