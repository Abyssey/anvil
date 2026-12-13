import type { ChatMessage, StreamingAssistantDraft, ToolCallRecord } from "./types";

export type LiveTodoStatus = "pending" | "in_progress" | "completed" | "cancelled";

export interface LiveTodoItem {
  content: string;
  status: LiveTodoStatus;
}

export interface LiveTodoSummary {
  items: LiveTodoItem[];
  completedCount: number;
  totalCount: number;
  activeItem: LiveTodoItem | null;
  progressPct: number;
}

function normalizeTodoStatus(raw: unknown): LiveTodoStatus {
  const clean = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (clean === "completed" || clean === "done") return "completed";
  if (clean === "in_progress" || clean === "running") return "in_progress";
  if (clean === "cancelled" || clean === "skipped") return "cancelled";
  return "pending";
}

function parseTodoCallsReversed(toolCalls: readonly ToolCallRecord[]): LiveTodoItem[] | null {
  for (let i = toolCalls.length - 1; i >= 0; i -= 1) {
    const tc = toolCalls[i];
    if (tc.name !== "write_todos") continue;
    const rawTodos = tc.args?.todos;
    if (!Array.isArray(rawTodos) || rawTodos.length === 0) continue;
    const parsed: LiveTodoItem[] = [];
    for (const entry of rawTodos) {
      if (typeof entry !== "object" || entry === null) continue;
      const obj = entry as Record<string, unknown>;
      const content = typeof obj.content === "string" ? obj.content.trim() : "";
      if (!content) continue;
      parsed.push({ content, status: normalizeTodoStatus(obj.status) });
    }
    if (parsed.length > 0) return parsed;
  }
  return null;
}

export function extractLatestTodos(
  messages: readonly ChatMessage[],
  streamingSource: StreamingAssistantDraft | readonly ToolCallRecord[] | null,
): LiveTodoSummary | null {
  const streamingCalls = Array.isArray(streamingSource)
    ? streamingSource
    : (streamingSource as StreamingAssistantDraft | null)?.toolCalls ?? null;
  let items = streamingCalls ? parseTodoCallsReversed(streamingCalls) : null;
  if (!items) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.role !== "assistant" || !Array.isArray(m.tool_calls)) continue;
      items = parseTodoCallsReversed(m.tool_calls);
      if (items) break;
    }
  }
  if (!items || items.length === 0) return null;

  const totalCount = items.length;
  const completedCount = items.filter((item) => item.status === "completed").length;
  const activeItem = items.find((item) => item.status === "in_progress") ?? null;
  const progressPct = Math.round((completedCount / totalCount) * 100);
  return {
    items,
    completedCount,
    totalCount,
    activeItem,
    progressPct,
  };
}
