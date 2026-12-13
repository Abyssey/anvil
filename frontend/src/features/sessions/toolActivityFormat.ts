import type { ChatMessage, ToolCallRecord } from "./types";

type ExplorationToolCategory = "list" | "read" | "search";
type ActivityToolCategory = ExplorationToolCategory | "edit" | "exec" | "todo";

const MAX_DERIVED_TURN_DURATION_MS = 24 * 3600 * 1000;
const READ_TOOLS = new Set(["read_file", "view_file"]);
const SEARCH_TOOLS = new Set(["grep", "glob", "find_files", "search", "search_files"]);
const LIST_TOOLS = new Set(["ls", "list_files"]);
const EDIT_TOOLS = new Set(["edit_file", "write_file", "delete"]);
const EXEC_TOOLS = new Set(["execute", "bash"]);
const TODO_TOOLS = new Set(["write_todos"]);
const SEARCH_ARG_KEYS = ["pattern", "query", "q", "regex", "path", "file_path"] as const;
const DEFAULT_ARG_KEYS = [
  "file_path",
  "path",
  "command",
  "subagent_type",
  "pattern",
  "query",
  "dir",
  "directory",
] as const;

export const normTool = (name: string): string => name.trim().toLowerCase();
export const isInProgressCall = (call: ToolCallRecord): boolean =>
  call.status === "running" || call.status === "pending";
export const isErroredCall = (call: ToolCallRecord): boolean =>
  call.status === "error" || call.status === "cancelled";
export const truncateShort = (value: string, max: number): string =>
  value.length <= max ? value : `${value.slice(0, Math.max(1, max - 1))}…`;

const fileBasename = (raw: string | undefined): string =>
  raw ? (raw.trim().replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).pop() ?? "") : "";

export function firstToolStr(args: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return undefined;
}

function getExplorationToolCategory(name: string): ExplorationToolCategory | null {
  const normalized = normTool(name);
  if (READ_TOOLS.has(normalized)) return "read";
  if (SEARCH_TOOLS.has(normalized)) return "search";
  if (LIST_TOOLS.has(normalized)) return "list";
  return null;
}

function getActivityToolCategory(name: string): ActivityToolCategory | null {
  const exploration = getExplorationToolCategory(name);
  if (exploration) return exploration;
  const normalized = normTool(name);
  if (EDIT_TOOLS.has(normalized)) return "edit";
  if (EXEC_TOOLS.has(normalized)) return "exec";
  if (TODO_TOOLS.has(normalized)) return "todo";
  return null;
}

export const isReadExplorationTool = (name: string): boolean =>
  getExplorationToolCategory(name) !== null;
export const isGroupedActivityTool = (name: string): boolean =>
  getActivityToolCategory(name) !== null;

function formatDirLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/" || trimmed.length <= 44) return trimmed;
  const parts = trimmed.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  return parts.length >= 2 ? `…/${parts.slice(-2).join("/")}` : truncateShort(trimmed, 44);
}

export function formatToolTarget(args: Record<string, unknown>, toolName?: string): string | undefined {
  if (toolName && TODO_TOOLS.has(normTool(toolName)) && Array.isArray(args.todos)) {
    return `${args.todos.length} items`;
  }
  return firstToolStr(
    args,
    toolName && getExplorationToolCategory(toolName) === "search" ? SEARCH_ARG_KEYS : DEFAULT_ARG_KEYS,
  );
}

export function formatExplorationLiveStatus(calls: readonly ToolCallRecord[]): string {
  if (calls.length === 0) return "Exploring codebase...";
  const target = [...calls].reverse().find(isInProgressCall) ?? calls[calls.length - 1];
  const category = getActivityToolCategory(target.name);
  if (category === "read") {
    const base = fileBasename(firstToolStr(target.args, ["file_path", "path", "file", "target"]));
    return base ? `Reading ${truncateShort(base, 44)}...` : "Reading file...";
  }
  if (category === "search") {
    const pat = firstToolStr(target.args, ["pattern", "query", "q", "regex"]);
    if (pat) return `Searching "${truncateShort(pat, 40)}"...`;
    const searchPath = firstToolStr(target.args, ["path", "dir", "directory"]);
    return searchPath ? `Searching ${formatDirLabel(searchPath)}...` : "Searching code...";
  }
  if (category === "list") {
    const dirPath = firstToolStr(target.args, ["path", "dir", "directory", "file_path"]);
    return dirPath ? `Listing ${formatDirLabel(dirPath)}...` : "Listing directory...";
  }
  if (category === "edit") {
    const base = fileBasename(firstToolStr(target.args, ["file_path", "path", "file", "target"]));
    return base ? `Editing ${truncateShort(base, 44)}...` : "Editing file...";
  }
  if (category === "exec") {
    const cmd = firstToolStr(target.args, ["command", "cmd"])?.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    return cmd ? `Running ${truncateShort(cmd, 44)}...` : "Running command...";
  }
  return category === "todo" ? "Updating tasks..." : "Exploring codebase...";
}

export function formatExplorationSummary(calls: readonly ToolCallRecord[]): string {
  let lists = 0, reads = 0, searches = 0, edits = 0, execs = 0, todos = 0;
  for (const call of calls) {
    const category = getActivityToolCategory(call.name);
    if (category === "list") lists += 1;
    else if (category === "read") reads += 1;
    else if (category === "search") searches += 1;
    else if (category === "edit") edits += 1;
    else if (category === "exec") execs += 1;
    else if (category === "todo") todos += 1;
  }
  const parts = [
    lists > 0 ? `Listed ${lists} ${lists === 1 ? "dir" : "dirs"}` : "",
    reads > 0 ? `Read ${reads} ${reads === 1 ? "file" : "files"}` : "",
    searches > 0 ? `${searches} ${searches === 1 ? "search" : "searches"}` : "",
    edits > 0 ? `Edited ${edits} ${edits === 1 ? "file" : "files"}` : "",
    execs > 0 ? `Ran ${execs} ${execs === 1 ? "cmd" : "cmds"}` : "",
    todos > 0 ? `Updated todos ${todos}x` : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : `Explored (${calls.length})`;
}

export function formatCompactDuration(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (safe < 1000) return "<1s";
  const sec = Math.floor(safe / 1000);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return [h > 0 ? `${h}h` : "", m > 0 ? `${m}m` : "", s > 0 ? `${s}s` : ""].filter(Boolean).join(" ");
}

export const formatWorkedDuration = (ms: number): string =>
  `Worked for ${formatCompactDuration(ms)}`;
export const formatWorkingDuration = (ms: number): string =>
  `Working · ${formatCompactDuration(ms)}`;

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
