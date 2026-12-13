import type { ModelStepMetric, PendingInterrupt } from "@/features/sessions";
import { scrubTraceText } from "./scrub";
import {
  EXPLORATION_TOOLS,
  MUTATING_TOOLS,
  isVerifyExec,
  normalizeWorkspaceRelPath,
} from "./toolSummary";
import type { NestedToolCallNode, TurnTraceItem } from "./types";

export interface PartitionedStep {
  stepIndex: number;
  metric?: ModelStepMetric;
  tools: NestedToolCallNode[];
}

export function partitionTurnSteps(turn: TurnTraceItem): PartitionedStep[] {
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
        if (node && !used.has(node)) {
          matched.push(node);
          used.add(node);
        }
      }
    } else if (step.tool_names.length > 0) {
      let needed = step.tool_names.length;
      while (seqCursor < turn.rootTools.length && needed > 0) {
        const cand = turn.rootTools[seqCursor++];
        if (!used.has(cand)) {
          matched.push(cand);
          used.add(cand);
          needed -= 1;
        }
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

export function describeStepCategory(
  stepIdx: number,
  tools: readonly NestedToolCallNode[],
  workspacePath: string,
): string {
  if (tools.length === 0) return `Step ${stepIdx} · Reasoning`;
  const names = tools.map((t) => t.record.name);
  if (names.every((n) => n === "ask_user")) return `Step ${stepIdx} · Ask user`;
  if (names.every((n) => n === "write_todos")) return `Step ${stepIdx} · Update todos`;
  if (names.some((n) => n === "task")) {
    const subs = [
      ...new Set(
        tools
          .filter((t) => t.record.name === "task")
          .map((t) => String(t.record.args?.subagent_type || "explorer")),
      ),
    ];
    return `Step ${stepIdx} · Subagent (${subs.join(", ")})`;
  }
  const edits = tools.filter((t) => MUTATING_TOOLS.has(t.record.name));
  if (edits.length > 0) {
    const firstFp =
      typeof edits[0].record.args?.file_path === "string"
        ? normalizeWorkspaceRelPath(edits[0].record.args.file_path, workspacePath)
        : "";
    if (firstFp === "/artifacts/implementation_plan.md") return `Step ${stepIdx} · Write plan`;
    if (firstFp === "/artifacts/walkthrough.md") return `Step ${stepIdx} · Write walkthrough`;
    const base = firstFp.split("/").pop() || "file";
    return edits.length === 1
      ? `Step ${stepIdx} · Edit ${base}`
      : `Step ${stepIdx} · Edit ${edits.length} files`;
  }
  if (tools.some((t) => isVerifyExec(t.record))) return `Step ${stepIdx} · Run checks`;
  if (names.some((n) => n === "execute")) return `Step ${stepIdx} · Run shell`;
  if (names.every((n) => EXPLORATION_TOOLS.has(n))) {
    return tools.length === 1
      ? `Step ${stepIdx} · Read (${names[0]})`
      : `Step ${stepIdx} · Explore (${tools.length} calls)`;
  }
  return `Step ${stepIdx} · Tools (${tools.length} calls)`;
}

export function interruptMeta(pending: PendingInterrupt): {
  title: string;
  badge: string;
  summary: string;
} {
  if (pending.kind === "user_question") {
    const firstQ = pending.questions?.[0]?.question ?? pending.summary;
    return { title: "Waiting for user answer", badge: "Input needed", summary: firstQ };
  }
  if (pending.kind === "plan_review") {
    return {
      title: "Plan review required",
      badge: "Plan review",
      summary: pending.summary || "Review and approve implementation_plan.md.",
    };
  }
  if (pending.kind === "mcp_tool_approval") {
    return {
      title: "MCP tool approval required",
      badge: "MCP approval",
      summary: pending.summary || "External MCP tool execution requires approval.",
    };
  }
  if (pending.kind === "file_approval") {
    return {
      title: "File edit approval required",
      badge: "Edit approval",
      summary: pending.command ? scrubTraceText(pending.command) : pending.summary,
    };
  }
  return {
    title: "Shell command approval required",
    badge: "Approval needed",
    summary: pending.command ? scrubTraceText(pending.command) : pending.summary,
  };
}
