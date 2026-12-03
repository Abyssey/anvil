import type { ChatMessage, ToolCallRecord } from "./types";

export const MAX_DERIVED_TURN_DURATION_MS = 24 * 3600 * 1000;
export type ExplorationToolCategory = "list" | "read" | "search";
export type ActivityToolCategory = ExplorationToolCategory | "edit" | "exec" | "todo";

const READ_TOOLS = new Set(["read_file", "view_file"]);
const SEARCH_TOOLS = new Set(["grep", "glob", "find_files", "search", "search_files"]);
const LIST_TOOLS = new Set(["ls", "list_files"]);
const EDIT_TOOLS = new Set(["edit_file", "write_file", "delete"]);
const EXEC_TOOLS = new Set(["execute", "bash"]);
const TODO_TOOLS = new Set(["write_todos"]);
const SEARCH_ARG_KEYS = ["pattern", "query", "q", "regex", "path", "file_path"] as const;
const DEFAULT_ARG_KEYS = ["file_path", "path", "command", "subagent_type", "pattern", "query", "dir", "directory"] as const;

export const normTool = (name: string): string => name.trim().toLowerCase();
export const isInProgressCall = (call: ToolCallRecord): boolean => call.status === "running" || call.status === "pending";
export const isErroredCall = (call: ToolCallRecord): boolean => call.status === "error" || call.status === "cancelled";
export const truncateShort = (v: string, max: number): string => (v.length <= max ? v : `${v.slice(0, Math.max(1, max - 1))}…`);
const fileBasename = (raw: string | undefined): string =>
  raw ? (raw.trim().replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).pop() ?? "") : "";

export function firstToolStr(args: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const k of keys) {
    const val = args[k];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return undefined;
}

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

function formatDirLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/" || trimmed.length <= 44) return trimmed;
  const parts = trimmed.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  return parts.length >= 2 ? `…/${parts.slice(-2).join("/")}` : truncateShort(trimmed, 44);
}

export function formatToolTarget(args: Record<string, unknown>, toolName?: string): string | undefined {
  if (toolName && TODO_TOOLS.has(normTool(toolName)) && Array.isArray(args.todos)) {
    return `${args.todos.length}개 항목`;
  }
  return firstToolStr(args, toolName && getExplorationToolCategory(toolName) === "search" ? SEARCH_ARG_KEYS : DEFAULT_ARG_KEYS);
}

export function formatExplorationLiveStatus(calls: readonly ToolCallRecord[]): string {
  if (calls.length === 0) return "코드베이스 탐색 중...";
  const target = [...calls].reverse().find(isInProgressCall) ?? calls[calls.length - 1];
  const cat = getActivityToolCategory(target.name);
  if (cat === "read") {
    const base = fileBasename(firstToolStr(target.args, ["file_path", "path", "file", "target"]));
    return base ? `${truncateShort(base, 44)} 읽는 중...` : "파일 읽는 중...";
  }
  if (cat === "search") {
    const pat = firstToolStr(target.args, ["pattern", "query", "q", "regex"]);
    if (pat) return `"${truncateShort(pat, 40)}" 검색 중...`;
    const sp = firstToolStr(target.args, ["path", "dir", "directory"]);
    return sp ? `${formatDirLabel(sp)} 검색 중...` : "코드 검색 중...";
  }
  if (cat === "list") {
    const dp = firstToolStr(target.args, ["path", "dir", "directory", "file_path"]);
    return dp ? `${formatDirLabel(dp)} 탐색 중...` : "폴더 탐색 중...";
  }
  if (cat === "edit") {
    const base = fileBasename(firstToolStr(target.args, ["file_path", "path", "file", "target"]));
    return base ? `${truncateShort(base, 44)} 수정 중...` : "파일 수정 중...";
  }
  if (cat === "exec") {
    const cmd = firstToolStr(target.args, ["command", "cmd"])?.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    return cmd ? `${truncateShort(cmd, 44)} 실행 중...` : "명령 실행 중...";
  }
  return cat === "todo" ? "작업 목록 갱신 중..." : "코드베이스 탐색 중...";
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
    lists > 0 ? `폴더 ${lists}개 탐색` : "", reads > 0 ? `파일 ${reads}개 읽음` : "",
    searches > 0 ? `검색 ${searches}회` : "", edits > 0 ? `파일 ${edits}개 수정` : "",
    execs > 0 ? `명령 ${execs}회 실행` : "", todos > 0 ? `할 일 ${todos}회 갱신` : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : `탐색 ${calls.length}회`;
}

export function formatCompactDuration(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (safe < 1000) return "<1s";
  const sec = Math.floor(safe / 1000);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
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

export {
  groupToolCalls,
  parseReviewFindingCounts,
  type ExplorationGroupBlock,
  type GroupedToolBlock,
  type ReviewFindingCounts,
  type SingleToolBlock,
  type SubagentGroupBlock,
  type SubagentRunItem,
} from "./toolCallGrouping";
