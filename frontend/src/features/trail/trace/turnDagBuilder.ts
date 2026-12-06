import type { PendingInterrupt, ToolCallRecord } from "@/features/sessions";
import { toGuardrailInspectPayload, toReasoningInspectPayload, toSubagentInspectPayload, toToolInspectPayload } from "./inspectPayloads";
import { scrubTraceText } from "./scrub";
import { describeStepCategory, interruptMeta, partitionTurnSteps } from "./stepPartition";
import { classifyGuardrail, formatDurationCompact, isInFlight, MUTATING_TOOLS, normalizeWorkspaceRelPath, summarizeToolTarget } from "./toolSummary";
import type { TrailComponentNode, TrailInspectPayload, TrailRecentFile, TrailStatus, TrailTaskItem, TurnTraceItem } from "./types";

const toolStatus = (tc: ToolCallRecord): TrailStatus =>
  isInFlight(tc) ? "active" : tc.status === "error" || tc.status === "cancelled" ? "blocked" : "done";

export interface TurnDagResult {
  components: TrailComponentNode[];
  tasks: TrailTaskItem[];
  activeNodeId: string | null;
  activeTool: { name: string; target: string } | null;
  tailNodeId: string;
}

export interface BuildTurnDagParams {
  turn: TurnTraceItem;
  bandIdx: number;
  isLastTurn: boolean;
  prevTurnTailId: string | null;
  workspacePath: string;
  modeUpper: string;
  trimmedErr: string;
  pending: PendingInterrupt | null;
  hasStreamingContent?: boolean;
}

export function buildTurnDagNodes({
  turn,
  bandIdx,
  isLastTurn,
  prevTurnTailId,
  workspacePath,
  modeUpper,
  trimmedErr,
  pending,
  hasStreamingContent,
}: BuildTurnDagParams): TurnDagResult {
  const ctx = { workspacePath, modeUpper, trimmedErr, pending, hasStreamingContent };
  const components: TrailComponentNode[] = [];
  const tasks: TrailTaskItem[] = [];
  let activeNodeId: string | null = null;
  let activeTool: { name: string; target: string } | null = null;
  let col = 0;

  const promptId = `turn-${turn.turnIndex}-prompt`;
  const promptInspect: TrailInspectPayload = {
    kind: "prompt", turnIndex: turn.turnIndex, mode: modeUpper,
    userPrompt: turn.userPrompt, checkpointId: turn.checkpointId,
  };
  components.push({
    id: promptId, band: bandIdx, col,
    title: `Turn ${turn.turnIndex} · 요청`,
    meta: turn.userPrompt ? turn.userPrompt.replace(/\s+/g, " ").slice(0, 52) : `${modeUpper} 실행`,
    status: "done", progressPct: 100, hasBar: false, needs: [],
    links: prevTurnTailId ? [prevTurnTailId] : undefined, recentFiles: [],
    footerHint: turn.checkpointId ? `ckpt ${turn.checkpointId.slice(0, 7)}` : `${modeUpper} 모드`,
    inspect: promptInspect,
  });
  tasks.push({
    id: `${promptId}-task`, parent: promptId,
    title: turn.userPrompt ? turn.userPrompt.slice(0, 56) : `Turn ${turn.turnIndex} 프롬프트`,
    detail: turn.userPrompt || undefined, badge: modeUpper, status: "done", inspect: promptInspect,
  });

  let prevNeeds: string[] = [promptId];
  for (const bucket of partitionTurnSteps(turn)) {
    col += 1;
    const stepNodeId = `turn-${turn.turnIndex}-step-${bucket.stepIndex}`;
    const stepTitle = describeStepCategory(bucket.stepIndex, bucket.tools, workspacePath);
    const runningInStep = bucket.tools.find((rt) => isInFlight(rt.record) || rt.children.some(isInFlight));
    const blockedInStep = bucket.tools.some((rt) => rt.record.status === "error" || rt.record.status === "cancelled");
    const doneCount = bucket.tools.filter((rt) => !isInFlight(rt.record)).length;
    const stepStatus: TrailStatus = runningInStep ? "active" : blockedInStep ? "blocked" : "done";

    if (runningInStep) {
      const runningChild = runningInStep.children.find(isInFlight);
      activeTool = runningChild
        ? { name: runningChild.name, target: summarizeToolTarget(runningChild, workspacePath) }
        : { name: runningInStep.record.name, target: runningInStep.targetSummary };
      activeNodeId = stepNodeId;
    }

    const stepDur = bucket.metric?.duration_ms ?? bucket.tools.reduce((a, t) => a + (t.record.duration_ms ?? 0), 0);
    const stepTok = (bucket.metric?.input_tokens ?? 0) + (bucket.metric?.output_tokens ?? 0);
    const recentFiles: TrailRecentFile[] = [];
    for (const rt of bucket.tools) {
      const rawFp = typeof rt.record.args?.file_path === "string" ? normalizeWorkspaceRelPath(rt.record.args.file_path, workspacePath) : "";
      if (rawFp && !rawFp.startsWith("/artifacts")) {
        const base = rawFp.split("/").pop() ?? rawFp;
        const editable = MUTATING_TOOLS.has(rt.record.name) && rt.record.status === "success";
        if (!recentFiles.some((f) => f.file === base)) recentFiles.push({ file: base, count: 1, editable });
      }
    }

    const stepInspect = toReasoningInspectPayload(turn, bucket.metric, bucket.tools, workspacePath, stepTitle);
    const metaText = runningInStep && activeTool
      ? `실행 중: ${activeTool.name} · ${activeTool.target}`
      : bucket.tools.length === 1
        ? `${bucket.tools[0].record.name} · ${bucket.tools[0].targetSummary}`
        : bucket.tools.length > 1
          ? `${doneCount}/${bucket.tools.length} 완료${stepTok > 0 ? ` · ${stepTok.toLocaleString()} tok` : ""}`
          : stepTok > 0 ? `${stepTok.toLocaleString()} tok 추론` : "모델 추론 완료";

    components.push({
      id: stepNodeId, band: bandIdx, col, title: stepTitle, meta: metaText, status: stepStatus,
      activeWord: stepStatus === "active" ? "실행 중" : stepStatus === "blocked" ? "차단·오류" : undefined,
      progressPct: bucket.tools.length > 0 ? Math.round((doneCount / bucket.tools.length) * 100) : 100,
      hasBar: true, needs: prevNeeds, recentFiles,
      footerHint: stepDur > 0 ? formatDurationCompact(stepDur) : undefined, inspect: stepInspect,
    });
    tasks.push({
      id: `${stepNodeId}-reason`, parent: stepNodeId, title: `Step ${bucket.stepIndex} 추론 및 입출력 요약`,
      badge: stepTok > 0 ? `${stepTok} tok` : bucket.metric?.has_thinking ? "think" : undefined,
      durationLabel: stepDur > 0 ? formatDurationCompact(stepDur) : undefined,
      status: stepStatus === "active" ? "active" : "done", inspect: stepInspect,
    });

    bucket.tools.forEach((rt, tIdx) => {
      const guard = classifyGuardrail(rt.record);
      if (guard) {
        tasks.push({
          id: `${stepNodeId}-guard-${rt.record.id || tIdx}`, parent: stepNodeId,
          title: `[${guard.kind}] ${rt.record.name} 차단`, detail: guard.reason, badge: "차단됨", status: "blocked",
          inspect: toGuardrailInspectPayload(guard, turn.turnIndex, workspacePath),
        });
        return;
      }
      const toolPayload = rt.record.name === "task"
        ? toSubagentInspectPayload(rt, turn.turnIndex, workspacePath)
        : toToolInspectPayload(rt.record, workspacePath, turn.turnIndex);
      tasks.push({
        id: `${stepNodeId}-tool-${rt.record.id || tIdx}`, parent: stepNodeId,
        title: `${rt.record.name} · ${rt.targetSummary}`,
        badge: toolPayload.kind === "tool" && toolPayload.editable ? "Diff" : undefined,
        durationLabel: rt.record.duration_ms != null ? formatDurationCompact(rt.record.duration_ms) : undefined,
        status: toolStatus(rt.record),
        ...(toolPayload.kind === "tool" && toolPayload.editable && toolPayload.filePath ? { filePath: toolPayload.filePath, editable: true } : {}),
        inspect: toolPayload,
      });
    });

    const subRuns = bucket.tools.filter((rt) => rt.record.name === "task");
    if (subRuns.length > 0) {
      col += 1;
      const branchIds: string[] = [];
      subRuns.forEach((subRt, sIdx) => {
        const subId = `${stepNodeId}-sub-${sIdx}`;
        branchIds.push(subId);
        const subPayload = toSubagentInspectPayload(subRt, turn.turnIndex, workspacePath);
        const subRunning = isInFlight(subRt.record) || subRt.children.some(isInFlight);
        const subStatus: TrailStatus = subRunning ? "active" : subRt.record.status === "error" ? "blocked" : "done";
        if (subRunning) activeNodeId = subId;
        components.push({
          id: subId, band: bandIdx, col, title: `서브에이전트 · ${subPayload.subagentType}`,
          meta: subPayload.description, status: subStatus, activeWord: subRunning ? "탐색 중" : undefined,
          progressPct: subRunning ? 65 : 100, hasBar: true, needs: [stepNodeId], recentFiles: [],
          footerHint: `${subRt.children.length}개 내부 호출`, inspect: subPayload,
        });
        tasks.push({
          id: `${subId}-report`, parent: subId, title: `${subPayload.subagentType} 리포트 및 지시문`,
          durationLabel: subRt.record.duration_ms != null ? formatDurationCompact(subRt.record.duration_ms) : undefined,
          status: subStatus, inspect: subPayload,
        });
        subRt.children.slice(0, 8).forEach((child, cIdx) => {
          tasks.push({
            id: `${subId}-child-${child.id || cIdx}`, parent: subId,
            title: `↳ ${child.name} · ${summarizeToolTarget(child, workspacePath)}`,
            durationLabel: child.duration_ms != null ? formatDurationCompact(child.duration_ms) : undefined,
            status: toolStatus(child), inspect: toToolInspectPayload(child, workspacePath, turn.turnIndex),
          });
        });
      });
      prevNeeds = branchIds;
    } else {
      prevNeeds = [stepNodeId];
    }
  }

  if (turn.isStreaming) {
    if (!activeTool) {
      col += 1;
      const frontierId = `turn-${turn.turnIndex}-frontier`;
      activeNodeId = frontierId;
      const isWriting = Boolean(ctx.hasStreamingContent);
      const liveSnippet = (isWriting ? turn.assistantContent : turn.thinking).replace(/\s+/g, " ").trim().slice(-54);
      const frontierInspect = toReasoningInspectPayload(turn, undefined, [], workspacePath, isWriting ? "최종 답변 작성 중" : "모델 추론 및 다음 단계 계획 중");
      components.push({
        id: frontierId, band: bandIdx, col,
        title: isWriting ? "최종 답변 작성 중" : "모델 추론 및 계획 수립 중",
        meta: liveSnippet || (isWriting ? "응답 토큰 스트리밍 중..." : "컨텍스트 분석 및 다음 도구 결정 중..."),
        status: "active", activeWord: `${isWriting ? "답변 생성" : "추론 중"} · ${formatDurationCompact(turn.durationMs)}`,
        progressPct: isWriting ? 80 : 45, hasBar: true, needs: prevNeeds, recentFiles: [], inspect: frontierInspect,
      });
      tasks.push({
        id: `${frontierId}-live`, parent: frontierId,
        title: isWriting ? "실시간 응답 스트림 보기" : "실시간 사고(<think>) 스트림 보기",
        durationLabel: formatDurationCompact(turn.durationMs), status: "active", inspect: frontierInspect,
      });
      return { components, tasks, activeNodeId, activeTool, tailNodeId: frontierId };
    }
    return { components, tasks, activeNodeId, activeTool, tailNodeId: prevNeeds[0] ?? promptId };
  }

  if (isLastTurn && pending) {
    col += 1;
    const intId = `turn-${turn.turnIndex}-interrupt`;
    activeNodeId = intId;
    const meta = interruptMeta(pending);
    const intPayload: TrailInspectPayload = {
      kind: "interrupt", turnIndex: turn.turnIndex, interruptKind: pending.kind, title: meta.title,
      summary: scrubTraceText(meta.summary), command: pending.command ? scrubTraceText(pending.command) : null,
      questions: pending.questions?.map((q) => scrubTraceText(q.question)),
    };
    components.push({
      id: intId, band: bandIdx, col, title: meta.title, meta: meta.summary.slice(0, 52),
      status: "active", activeWord: meta.badge, progressPct: 50, hasBar: true, needs: prevNeeds, recentFiles: [], inspect: intPayload,
    });
    tasks.push({ id: `${intId}-detail`, parent: intId, title: meta.summary.slice(0, 56), badge: meta.badge, status: "active", inspect: intPayload });
    return { components, tasks, activeNodeId, activeTool, tailNodeId: intId };
  }

  if (isLastTurn && trimmedErr) {
    col += 1;
    const errId = `turn-${turn.turnIndex}-error`;
    activeNodeId = errId;
    const errPayload: TrailInspectPayload = { kind: "stream_error", errorMessage: trimmedErr, mode: modeUpper, userPrompt: turn.userPrompt };
    components.push({
      id: errId, band: bandIdx, col, title: "실행 오류 중단", meta: trimmedErr.slice(0, 52),
      status: "blocked", activeWord: "오류", progressPct: 100, hasBar: true, needs: prevNeeds, recentFiles: [], inspect: errPayload,
    });
    tasks.push({ id: `${errId}-detail`, parent: errId, title: trimmedErr.slice(0, 56), badge: "오류", status: "blocked", inspect: errPayload });
    return { components, tasks, activeNodeId, activeTool, tailNodeId: errId };
  }

  col += 1;
  const doneId = `turn-${turn.turnIndex}-done`;
  const stamp = turn.verificationStamp;
  const doneStatus: TrailStatus = stamp === "failed" ? "blocked" : "done";
  const doneTitle = stamp === "passed" ? "검증 통과 · 답변 완료" : stamp === "failed" ? "검증 실패 · 답변 완료" : "답변 완료";
  const finalInspect = toReasoningInspectPayload(turn, undefined, [], workspacePath, `Turn ${turn.turnIndex} 최종 응답`);
  const editedRecent: TrailRecentFile[] = turn.changedFiles.slice(0, 3).map((fp) => ({ file: fp.split("/").pop() ?? fp, count: 1, editable: true }));
  components.push({
    id: doneId, band: bandIdx, col, title: doneTitle,
    meta: turn.assistantContent ? turn.assistantContent.replace(/\s+/g, " ").slice(0, 52) : formatDurationCompact(turn.durationMs),
    status: doneStatus, progressPct: 100, hasBar: false, needs: prevNeeds, recentFiles: editedRecent,
    footerHint: turn.durationMs > 0 ? formatDurationCompact(turn.durationMs) : undefined, inspect: finalInspect,
  });
  tasks.push({
    id: `${doneId}-answer`, parent: doneId, title: "최종 응답 전문 보기",
    badge: stamp === "passed" ? "Verified" : stamp === "failed" ? "Failed" : undefined,
    durationLabel: turn.durationMs > 0 ? formatDurationCompact(turn.durationMs) : undefined,
    status: doneStatus, inspect: finalInspect,
  });
  turn.changedFiles.slice(0, 6).forEach((fp, fIdx) => {
    tasks.push({
      id: `${doneId}-diff-${fIdx}`, parent: doneId, title: `${fp.split("/").pop() ?? fp} 변경분 확인`,
      detail: fp, badge: "Diff", status: "done", filePath: fp, editable: true,
    });
  });
  if (isLastTurn && activeNodeId === null) activeNodeId = doneId;
  return { components, tasks, activeNodeId, activeTool, tailNodeId: doneId };
}
