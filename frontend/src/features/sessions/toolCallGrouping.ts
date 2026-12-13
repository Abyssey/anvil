import type { ToolCallRecord } from "./types";
import {
  firstToolStr,
  formatCompactDuration,
  formatExplorationLiveStatus,
  formatExplorationSummary,
  isErroredCall,
  isGroupedActivityTool,
  isInProgressCall,
  isReadExplorationTool,
  normTool,
  truncateShort,
} from "./toolActivityFormat";

export {
  computeAssistantTurnDurationMs,
  formatExplorationLiveStatus,
  formatExplorationSummary,
  formatToolTarget,
  formatWorkedDuration,
  formatWorkingDuration,
  isGroupedActivityTool,
  isReadExplorationTool,
} from "./toolActivityFormat";

type ExplorationGroupStatus = "running" | "completed";
export type SubagentRole = "explorer" | "reviewer" | "general";
type SubagentStatus = "running" | "completed" | "error";

export interface ExplorationGroupBlock {
  kind: "exploration_group";
  id: string;
  calls: readonly ToolCallRecord[];
  status: ExplorationGroupStatus;
  activeLabel: string;
  summaryLabel: string;
  errorCount: number;
}

interface SingleToolBlock {
  kind: "single_tool";
  id: string;
  call: ToolCallRecord;
}

interface ReviewFindingCounts {
  important: number;
  nit: number;
  preExisting: number;
}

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

interface GroupToolCallsOptions {
  isStreaming: boolean;
  hasAssistantTextStarted: boolean;
  groupKeyPrefix?: string;
  textSplitIndices?: readonly number[];
}

const ROLE_META: Record<SubagentRole, { fallbackDesc: string; activeMsg: string }> = {
  reviewer: {
    fallbackDesc: "Independent code review",
    activeMsg: "Reviewing changes in isolated context...",
  },
  explorer: {
    fallbackDesc: "Codebase exploration",
    activeMsg: "Exploring codebase in isolated context...",
  },
  general: {
    fallbackDesc: "Delegated task",
    activeMsg: "Running task in isolated context...",
  },
};

const stableCallToken = (call: ToolCallRecord, index: number): string =>
  call.id.trim() || `${normTool(call.name) || "tool"}-${index}`;

const parseReviewFindingCounts = (output: string): ReviewFindingCounts => ({
  important: (output.match(/\[\s*important\s*\]/gi) ?? []).length,
  nit: (output.match(/\[\s*nit\s*\]/gi) ?? []).length,
  preExisting: (output.match(/\[\s*pre-existing\s*\]/gi) ?? []).length,
});

function buildSubagentRunItem(
  taskCall: ToolCallRecord,
  taskIndex: number,
  nestedCalls: readonly ToolCallRecord[],
  options: GroupToolCallsOptions,
  prefix: string,
): SubagentRunItem {
  const subagentType = firstToolStr(taskCall.args, ["subagent_type", "agent", "type"]) ?? "subagent";
  const lowered = subagentType.trim().toLowerCase();
  const role: SubagentRole = lowered === "reviewer" ? "reviewer" : lowered === "explorer" ? "explorer" : "general";
  const roleLabel =
    role === "reviewer" ? "Code Reviewer" : role === "explorer" ? "Explorer" : subagentType.trim() || "Subagent";
  const rawDesc = firstToolStr(taskCall.args, ["description", "prompt", "task"]);
  const firstLine = rawDesc?.split(/\r?\n/).map((l) => l.replace(/^#+\s*/, "").trim()).find(Boolean);
  const description = firstLine ? truncateShort(firstLine, 84) : ROLE_META[role].fallbackDesc;

  const isError = taskCall.status === "error" || taskCall.status === "cancelled";
  const isRunning =
    options.isStreaming && (isInProgressCall(taskCall) || nestedCalls.some(isInProgressCall));
  const status: SubagentStatus = isError ? "error" : isRunning ? "running" : "completed";
  const durationMs =
    typeof taskCall.duration_ms === "number" && Number.isFinite(taskCall.duration_ms) && taskCall.duration_ms >= 0
      ? taskCall.duration_ms
      : null;
  const callWord = nestedCalls.length === 1 ? "tool call" : "tool calls";
  const activeLabel = nestedCalls.length > 0
    ? `${formatExplorationLiveStatus(nestedCalls)} · ${nestedCalls.length} ${callWord}`
    : ROLE_META[role].activeMsg;

  const expCalls = nestedCalls.filter((c) => isReadExplorationTool(c.name));
  const toolClause = nestedCalls.length === 0
    ? "no tool calls"
    : expCalls.length > 0
      ? `${nestedCalls.length} ${callWord} (${formatExplorationSummary(expCalls)})`
      : `${nestedCalls.length} ${callWord}`;
  const summaryLabel = `${status === "error" ? "Failed" : "Completed"} · ${toolClause}${durationMs !== null ? ` · ${formatCompactDuration(durationMs)}` : ""}`;
  const output = taskCall.output ?? "";

  return {
    id: `${prefix}:subagent-item:${taskIndex}:${stableCallToken(taskCall, taskIndex)}`,
    taskCall, subagentType, role, roleLabel, description, status, nestedCalls,
    activeLabel, summaryLabel, output, durationMs,
    findingCounts: role === "reviewer" && output.trim() ? parseReviewFindingCounts(output) : null,
  };
}

export function groupToolCalls(
  records: readonly ToolCallRecord[],
  options: GroupToolCallsOptions,
): GroupedToolBlock[] {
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
          const owner =
            [...preceding].reverse().find((t) => firstToolStr(records[t].args, ["subagent_type"])?.toLowerCase() === sub)
            ?? preceding[preceding.length - 1];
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
      status:
        trailing && options.isStreaming && !options.hasAssistantTextStarted && calls.some(isInProgressCall)
          ? "running"
          : "completed",
      activeLabel: formatExplorationLiveStatus(calls),
      summaryLabel: formatExplorationSummary(calls),
      errorCount: calls.filter(isErroredCall).length,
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
