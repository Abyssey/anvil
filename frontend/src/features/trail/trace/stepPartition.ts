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
  if (tools.length === 0) return `Step ${stepIdx} · 추론 및 요약`;
  const names = tools.map((t) => t.record.name);
  if (names.every((n) => n === "ask_user")) return `Step ${stepIdx} · 요구사항 질문`;
  if (names.every((n) => n === "write_todos")) return `Step ${stepIdx} · 작업 계획 정리`;
  if (names.some((n) => n === "task")) {
    const subs = [
      ...new Set(
        tools
          .filter((t) => t.record.name === "task")
          .map((t) => String(t.record.args?.subagent_type || "explorer")),
      ),
    ];
    return `Step ${stepIdx} · 서브에이전트 (${subs.join(", ")})`;
  }
  const edits = tools.filter((t) => MUTATING_TOOLS.has(t.record.name));
  if (edits.length > 0) {
    const firstFp =
      typeof edits[0].record.args?.file_path === "string"
        ? normalizeWorkspaceRelPath(edits[0].record.args.file_path, workspacePath)
        : "";
    if (firstFp === "/artifacts/implementation_plan.md") return `Step ${stepIdx} · 구현 계획서 작성`;
    if (firstFp === "/artifacts/walkthrough.md") return `Step ${stepIdx} · 결과 리포트 기록`;
    const base = firstFp.split("/").pop() || "파일";
    return edits.length === 1
      ? `Step ${stepIdx} · 파일 수정 (${base})`
      : `Step ${stepIdx} · 파일 ${edits.length}개 수정`;
  }
  if (tools.some((t) => isVerifyExec(t.record))) return `Step ${stepIdx} · 검증 테스트 실행`;
  if (names.some((n) => n === "execute")) return `Step ${stepIdx} · 셸 명령 실행`;
  if (names.every((n) => EXPLORATION_TOOLS.has(n))) {
    return tools.length === 1
      ? `Step ${stepIdx} · 코드 탐색 (${names[0]})`
      : `Step ${stepIdx} · 코드 탐색 (${tools.length}건)`;
  }
  return `Step ${stepIdx} · 도구 실행 (${tools.length}건)`;
}

export function interruptMeta(pending: PendingInterrupt): {
  title: string;
  badge: string;
  summary: string;
} {
  if (pending.kind === "user_question") {
    const firstQ = pending.questions?.[0]?.question ?? pending.summary;
    return { title: "사용자 질문 응답 대기", badge: "응답 대기", summary: firstQ };
  }
  if (pending.kind === "plan_review") {
    return {
      title: "구현 계획서 승인 대기",
      badge: "Proceed 대기",
      summary: pending.summary || "implementation_plan.md 검토 후 승인해주세요.",
    };
  }
  if (pending.kind === "mcp_tool_approval") {
    return {
      title: "MCP 도구 실행 승인 대기",
      badge: "MCP 승인",
      summary: pending.summary || "외부 MCP 도구 실행 승인이 필요합니다.",
    };
  }
  return {
    title: "셸 명령 실행 승인 대기",
    badge: "승인 대기",
    summary: pending.command ? scrubTraceText(pending.command) : pending.summary,
  };
}
