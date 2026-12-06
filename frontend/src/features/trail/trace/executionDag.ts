import type { RunMode, Session } from "@/features/sessions";
import type { WorkspaceInfo } from "@/features/workspace";
import { scrubTraceText } from "./scrub";
import { interruptMeta } from "./stepPartition";
import { formatDurationCompact } from "./toolSummary";
import { buildTurnDagNodes } from "./turnDagBuilder";
import type {
  AgentTrailBoardOptions,
  SessionTraceSummary,
  TrailBoard,
  TrailComponentNode,
  TrailTaskItem,
} from "./types";

export function buildAgentTrailBoard(
  summary: SessionTraceSummary,
  session: Session | null,
  workspaceInfo: WorkspaceInfo | null,
  mode: RunMode = "ask",
  scope: "all" | "latest" = "all",
  options: AgentTrailBoardOptions = {},
): TrailBoard {
  const workspacePath = session?.workspace_path ?? workspaceInfo?.path ?? "";
  const project = workspaceInfo?.name ?? session?.workspace_path?.split("/").pop() ?? "Workspace";
  const branch = workspaceInfo?.branch ?? "";
  const modeUpper = mode.toUpperCase();
  const trimmedErr = options.streamError?.trim() ? scrubTraceText(options.streamError.trim()) : "";
  const pending = session?.pending_interrupt ?? null;

  const scopedTurns =
    scope === "latest" && summary.turns.length > 0
      ? [summary.turns[summary.turns.length - 1]]
      : summary.turns;
  const isLive = scopedTurns.some((t) => t.isStreaming);
  const scopedIn = scopedTurns.reduce((a, t) => a + t.inputTokens, 0);
  const scopedOut = scopedTurns.reduce((a, t) => a + t.outputTokens, 0);
  const scopedDur = scopedTurns.reduce((a, t) => a + t.durationMs, 0);
  const scopedSteps = scopedTurns.reduce((a, t) => a + (t.steps.length > 0 ? t.steps.length : 1), 0);
  const tokenLabel =
    scopedIn + scopedOut > 0
      ? `${scopedIn.toLocaleString()} in / ${scopedOut.toLocaleString()} out tok`
      : undefined;

  const components: TrailComponentNode[] = [];
  const tasks: TrailTaskItem[] = [];
  let activeNodeId: string | null = null;
  let activeTool: { name: string; target: string } | null = null;
  let prevTurnTailId: string | null = null;

  if (scopedTurns.length === 0) {
    const idleId = "turn-0-standby";
    components.push({
      id: idleId, band: 0, col: 0,
      title: `실행 대기 중 (${modeUpper} 모드)`,
      meta: "프롬프트를 전송하면 시간순 실행 흐름이 여기에 표시됩니다.",
      status: "pending", progressPct: 0, hasBar: false, needs: [], recentFiles: [],
      footerHint: `${project}${branch ? ` (${branch})` : ""}`,
      inspect: { kind: "prompt", mode: modeUpper, userPrompt: "" },
    });
    if (trimmedErr) {
      const errId = "turn-0-error";
      activeNodeId = errId;
      components.push({
        id: errId, band: 0, col: 1, title: "실행 오류 발생", meta: trimmedErr.slice(0, 56),
        status: "blocked", activeWord: "오류", progressPct: 100, hasBar: true, needs: [idleId], recentFiles: [],
        inspect: { kind: "stream_error", errorMessage: trimmedErr, mode: modeUpper, userPrompt: "" },
      });
    }
  }

  for (let bandIdx = 0; bandIdx < scopedTurns.length; bandIdx += 1) {
    const res = buildTurnDagNodes({
      turn: scopedTurns[bandIdx],
      bandIdx,
      isLastTurn: bandIdx === scopedTurns.length - 1,
      prevTurnTailId,
      workspacePath,
      modeUpper,
      trimmedErr,
      pending,
      hasStreamingContent: options.hasStreamingContent,
    });
    components.push(...res.components);
    tasks.push(...res.tasks);
    if (res.activeNodeId) activeNodeId = res.activeNodeId;
    if (res.activeTool) activeTool = res.activeTool;
    prevTurnTailId = res.tailNodeId;
  }

  const latestTurn = scopedTurns[scopedTurns.length - 1] ?? null;
  const headline = isLive
    ? activeTool
      ? `${activeTool.name} 실행 중 (${activeTool.target})`
      : options.hasStreamingContent
        ? "최종 답변 작성 중"
        : `추론 및 계획 수립 중 (${formatDurationCompact(latestTurn?.durationMs ?? 0)})`
    : pending
      ? interruptMeta(pending).title
      : trimmedErr
        ? `실행 오류: ${trimmedErr.slice(0, 48)}`
        : latestTurn
          ? `${scopedTurns.length}개 턴 완료 (${formatDurationCompact(scopedDur)})`
          : "실행 대기 중";

  return {
    project, branch, components, tasks, activeNodeId,
    hud: {
      isLive, isAwaitingApproval: Boolean(pending), mode: modeUpper,
      stepLabel: `${scopedTurns.length}턴 · ${scopedSteps}스텝`,
      durationLabel: formatDurationCompact(scopedDur),
      headline: scrubTraceText(headline), activeNodeId,
      activeToolName: activeTool?.name, activeToolTarget: activeTool?.target, tokenLabel,
    },
  };
}
