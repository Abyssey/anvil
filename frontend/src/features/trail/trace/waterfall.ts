import type { PendingInterrupt } from "@/features/sessions";
import {
  toGuardrailInspectPayload,
  toReasoningInspectPayload,
  toSubagentInspectPayload,
  toToolInspectPayload,
} from "./inspectPayloads";
import { scrubTraceText } from "./scrub";
import { describeStepCategory, interruptMeta, partitionTurnSteps } from "./stepPartition";
import { MUTATING_TOOLS, normalizeWorkspaceRelPath, summarizeToolTarget } from "./toolSummary";
import type {
  NestedToolCallNode,
  SessionTraceSummary,
  TrailInspectPayload,
  TrailRunTelemetry,
  TurnTraceItem,
  WaterfallFilter,
  WaterfallSpanNode,
  WaterfallSpanStatus,
  WaterfallTurnModel,
} from "./types";

function withLazyInspect<T extends Omit<WaterfallSpanNode, "inspect">>(
  node: T,
  build: () => TrailInspectPayload,
): WaterfallSpanNode {
  let cached: TrailInspectPayload | undefined;
  return {
    ...node,
    get inspect(): TrailInspectPayload {
      if (cached === undefined) cached = build();
      return cached;
    },
  };
}

function quickToolPathMeta(
  tc: NestedToolCallNode["record"],
  workspacePath: string,
): { filePath?: string; editable?: boolean } {
  const rawFp = typeof tc.args?.file_path === "string" ? tc.args.file_path : "";
  if (!rawFp) return {};
  const normFp = normalizeWorkspaceRelPath(rawFp, workspacePath) || rawFp;
  const editable =
    MUTATING_TOOLS.has(tc.name) &&
    Boolean(normFp) &&
    !normFp.startsWith("/artifacts") &&
    tc.status === "success";
  return { filePath: normFp, editable };
}

function computeSharePct(durationMs: number | null | undefined, turnDurationMs: number): number {
  if (durationMs == null || durationMs <= 0 || turnDurationMs <= 0) return 0;
  return Math.max(4, Math.min(100, Math.round((durationMs / turnDurationMs) * 100)));
}

function isBottleneckSpan(
  durationMs: number | null | undefined,
  sharePct: number,
  turnDurationMs: number,
): boolean {
  return durationMs != null && turnDurationMs >= 300 && sharePct >= 35;
}

function mapToolStatus(status: string): WaterfallSpanStatus {
  if (status === "running" || status === "pending") return "running";
  if (status === "error") return "error";
  if (status === "cancelled") return "warning";
  return "success";
}

function buildToolSpan(
  rt: NestedToolCallNode,
  turn: TurnTraceItem,
  workspacePath: string,
  turnDur: number,
  idx: number,
): WaterfallSpanNode {
  if (rt.record.name === "task") {
    const rawType =
      typeof rt.record.args?.subagent_type === "string" ? rt.record.args.subagent_type.trim() : "";
    const subagentType = rawType || "subagent";
    const rawDesc =
      typeof rt.record.args?.description === "string" && rt.record.args.description.trim()
        ? rt.record.args.description.trim()
        : rt.targetSummary;
    const dur = rt.record.duration_ms ?? null;
    const sharePct = computeSharePct(dur, turnDur);
    const children: WaterfallSpanNode[] = rt.children.map((child, cIdx) => {
      const cDur = child.duration_ms ?? null;
      const cShare = computeSharePct(cDur, Math.max(dur ?? 0, turnDur));
      const meta = quickToolPathMeta(child, workspacePath);
      return withLazyInspect(
        {
          id: `wf-subtool-${turn.turnIndex}-${rt.record.id || idx}-${child.id || cIdx}`,
          turnIndex: turn.turnIndex,
          kind: "tool",
          label: child.name,
          target: summarizeToolTarget(child, workspacePath),
          status: mapToolStatus(child.status),
          durationMs: cDur,
          sharePct: cShare,
          isBottleneck: false,
          filePath: meta.filePath,
          editable: meta.editable,
        },
        () => toToolInspectPayload(child, workspacePath, turn.turnIndex),
      );
    });
    return withLazyInspect(
      {
        id: `wf-sub-${turn.turnIndex}-${rt.record.id || idx}`,
        turnIndex: turn.turnIndex,
        kind: "subagent",
        label: `subagent · ${subagentType}`,
        target: scrubTraceText(rawDesc),
        status: mapToolStatus(rt.record.status),
        durationMs: dur,
        sharePct,
        isBottleneck: isBottleneckSpan(dur, sharePct, turnDur),
        children,
      },
      () => toSubagentInspectPayload(rt, turn.turnIndex, workspacePath),
    );
  }

  const meta = quickToolPathMeta(rt.record, workspacePath);
  const dur = rt.record.duration_ms ?? null;
  const sharePct = computeSharePct(dur, turnDur);
  return withLazyInspect(
    {
      id: `wf-tool-${turn.turnIndex}-${rt.record.id || idx}`,
      turnIndex: turn.turnIndex,
      kind: "tool",
      label: rt.record.name,
      target: rt.targetSummary,
      status: mapToolStatus(rt.record.status),
      durationMs: dur,
      sharePct,
      isBottleneck: isBottleneckSpan(dur, sharePct, turnDur),
      filePath: meta.filePath,
      editable: meta.editable,
    },
    () => toToolInspectPayload(rt.record, workspacePath, turn.turnIndex),
  );
}

function matchesSpanFilter(span: WaterfallSpanNode, filter: WaterfallFilter): boolean {
  if (filter === "all") return true;
  if (filter === "tools") return span.kind === "tool" || span.kind === "subagent";
  if (filter === "subagents") return span.kind === "subagent";
  return (
    span.status === "error" ||
    span.status === "warning" ||
    span.kind === "guardrail" ||
    span.kind === "interrupt" ||
    Boolean(span.children?.some((c) => c.status === "error" || c.status === "warning"))
  );
}

export function buildWaterfallTurns(
  summary: SessionTraceSummary,
  scope: "all" | "latest",
  filter: WaterfallFilter,
  workspacePath: string,
  pendingInterrupt?: PendingInterrupt | null,
): WaterfallTurnModel[] {
  const sourceTurns =
    scope === "latest" && summary.turns.length > 0
      ? [summary.turns[summary.turns.length - 1]]
      : summary.turns;

  return sourceTurns.map((turn, idx) => {
    const isLatestTurn = idx === sourceTurns.length - 1;
    const turnDur = Math.max(1, turn.durationMs);

    const allSpans: WaterfallSpanNode[] = [];
    turn.guardrails.forEach((g, gIdx) => {
      const sharePct = computeSharePct(g.durationMs, turnDur);
      allSpans.push(
        withLazyInspect(
          {
            id: `wf-guard-${turn.turnIndex}-${gIdx}`,
            turnIndex: turn.turnIndex,
            kind: "guardrail",
            label: `[${g.kind}] ${g.toolName}`,
            target: scrubTraceText(g.reason),
            status: "warning",
            durationMs: g.durationMs ?? null,
            sharePct,
            isBottleneck: false,
          },
          () => toGuardrailInspectPayload(g, turn.turnIndex, workspacePath),
        ),
      );
    });

    const stepToolsByStep = new Map<number, NestedToolCallNode[]>();
    const partitioned = partitionTurnSteps(turn);
    for (const p of partitioned) stepToolsByStep.set(p.stepIndex, p.tools);

    turn.steps.forEach((step) => {
      const tools = stepToolsByStep.get(step.step_index) ?? [];
      const cat = step.subagent
        ? `Subagent (${step.subagent}) Step ${step.step_index}`
        : describeStepCategory(step.step_index, tools, workspacePath);
      const sharePct = computeSharePct(step.duration_ms, turnDur);
      allSpans.push(
        withLazyInspect(
          {
            id: `wf-step-${turn.turnIndex}-${step.step_index}`,
            turnIndex: turn.turnIndex,
            kind: "reasoning",
            label: cat,
            target: step.tool_names.length > 0 ? step.tool_names.join(", ") : "Model response",
            status: turn.isStreaming && step === turn.steps[turn.steps.length - 1] ? "running" : "success",
            durationMs: step.duration_ms,
            sharePct,
            isBottleneck: isBottleneckSpan(step.duration_ms, sharePct, turnDur),
            inputTokens: step.input_tokens,
            outputTokens: step.output_tokens,
          },
          () => toReasoningInspectPayload(turn, step, tools, workspacePath, cat),
        ),
      );
    });

    turn.rootTools.forEach((rt, rIdx) => {
      allSpans.push(buildToolSpan(rt, turn, workspacePath, turnDur, rIdx));
    });

    if (isLatestTurn && pendingInterrupt) {
      const meta = interruptMeta(pendingInterrupt);
      allSpans.push({
        id: `wf-interrupt-${turn.turnIndex}`,
        turnIndex: turn.turnIndex,
        kind: "interrupt",
        label: meta.title,
        target: meta.summary,
        status: "warning",
        durationMs: null,
        sharePct: 0,
        isBottleneck: false,
        inspect: {
          kind: "interrupt",
          turnIndex: turn.turnIndex,
          interruptKind: pendingInterrupt.kind,
          title: meta.title,
          summary: meta.summary,
          command: pendingInterrupt.command ?? null,
          questions: pendingInterrupt.questions?.map((q) => q.question),
        },
      });
    }

    const filteredSpans = allSpans.filter((sp) => matchesSpanFilter(sp, filter));
    const errorCount = allSpans.filter((sp) => sp.status === "error").length;

    return {
      turnIndex: turn.turnIndex,
      assistantMessageId: turn.assistantMessageId,
      isStreaming: turn.isStreaming,
      userPrompt: turn.userPrompt,
      durationMs: turn.durationMs,
      inputTokens: turn.inputTokens,
      outputTokens: turn.outputTokens,
      verificationStamp: turn.verificationStamp,
      spans: filteredSpans,
      errorCount,
      guardrailCount: turn.guardrails.length,
    };
  });
}

export function deriveRunTelemetry(
  summary: SessionTraceSummary,
  turns: readonly WaterfallTurnModel[],
  issueCount: number,
  pendingInterrupt: PendingInterrupt | null | undefined,
  contextWindowLimit: number,
): TrailRunTelemetry {
  const allSpans = turns.flatMap((t) => [
    ...t.spans,
    ...t.spans.flatMap((s) => s.children ?? []),
  ]);
  const runningSpan = [...allSpans].reverse().find((s) => s.status === "running");

  let bottleneckSpan: WaterfallSpanNode | null = null;
  for (const sp of allSpans) {
    if ((sp.durationMs ?? 0) > (bottleneckSpan?.durationMs ?? 0)) {
      bottleneckSpan = sp;
    }
  }

  let latestRootInput = 0;
  const lastTurn = summary.turns[summary.turns.length - 1];
  if (lastTurn) {
    const rootSteps = lastTurn.steps.filter((s) => !s.subagent && s.input_tokens > 0);
    latestRootInput =
      rootSteps[rootSteps.length - 1]?.input_tokens ?? lastTurn.inputTokens;
  }
  const safeLimit = Math.max(1_000, contextWindowLimit || 128_000);
  const contextPct = Math.min(100, Math.max(0, Math.round((latestRootInput / safeLimit) * 100)));

  let statusLabel = "Idle";
  let statusVariant: TrailRunTelemetry["statusVariant"] = "neutral";
  let headline = "Ready";

  if (pendingInterrupt) {
    statusLabel = interruptMeta(pendingInterrupt).badge;
    statusVariant = "warning";
    headline = interruptMeta(pendingInterrupt).title;
  } else if (summary.isStreaming) {
    statusLabel = "Running";
    statusVariant = "accent";
    headline = runningSpan ? runningSpan.label : "Reasoning";
  } else if (issueCount > 0) {
    statusLabel = `${issueCount} ${issueCount === 1 ? "issue" : "issues"}`;
    statusVariant = "error";
    headline = `Completed · ${issueCount} ${issueCount === 1 ? "issue" : "issues"}`;
  } else if (summary.totals.turnCount > 0) {
    statusLabel = "Completed";
    statusVariant = "success";
    headline = `Completed · ${summary.totals.turnCount} ${summary.totals.turnCount === 1 ? "turn" : "turns"}`;
  }

  return {
    headline,
    statusLabel,
    statusVariant,
    totalDurationMs: summary.totals.totalDurationMs,
    bottleneckSpan,
    inputTokens: summary.totals.inputTokens,
    outputTokens: summary.totals.outputTokens,
    contextPct,
    issueCount,
    subagentCount: summary.totals.subagentRuns,
  };
}
