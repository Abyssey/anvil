import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { List, ListItem } from "@astryxdesign/core/List";
import { ScrollableArea } from "@astryxdesign/core/ScrollableArea";
import { Section } from "@astryxdesign/core/Section";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import {
  ArrowsPointingInIcon, DocumentTextIcon, ExclamationTriangleIcon,
  MagnifyingGlassMinusIcon, MagnifyingGlassPlusIcon, MapIcon, SparklesIcon, ViewfinderCircleIcon,
} from "@heroicons/react/24/outline";
import { useWorkspace } from "../../state/workspaceContext";
import {
  isNodeUnfolded, type TrailComponentNode, type TrailInspectPayload, type TrailTaskItem, type TrailUiState,
} from "../../utils/agenttrailGraph";
import { mountAgentTrailStage, type AgentTrailCallbacks, type AgentTrailController } from "../../utils/agentTrailRenderer";
import {
  buildAgentTrailBoard, collectTrailIssues, deriveSessionTrace, formatDurationCompact,
  summarizeToolTarget, toGuardrailInspectPayload, toReasoningInspectPayload,
  toSubagentInspectPayload, toToolInspectPayload,
} from "../../utils/sessionTrace";
import { Composer } from "../chat/Composer";
import { PlanReviewBanner, ShellApprovalCard } from "../chat/ShellApprovalCard";
import { TrailInspectorPanel, type TrailInspectorSelection } from "./TrailInspectorPanel";

type TrailSubView = "pipeline" | "timeline";
type TurnScope = "all" | "latest";

const STATUS_BADGE: Record<string, "success" | "warning" | "error" | "info" | "neutral"> = {
  success: "success", error: "error", running: "info", cancelled: "warning",
};
const emptyUiState = (): TrailUiState => ({ openNodes: new Set(), closedNodes: new Set(), unfoldAll: false });

function ToolBadges({ durationMs, status }: { durationMs?: number | null; status: string }) {
  return (
    <HStack gap={1} vAlign="center">
      {durationMs != null && <Badge label={formatDurationCompact(durationMs)} variant="neutral" />}
      <Badge label={status} variant={STATUS_BADGE[status] ?? "neutral"} />
    </HStack>
  );
}

export interface AgentTrailViewProps {
  embeddedInSplit?: boolean;
}

export function AgentTrailView({ embeddedInSplit = false }: AgentTrailViewProps) {
  const { state, actions } = useWorkspace();
  const sessionId = state.activeSession?.id ?? "empty";
  const savedCamera = actions.getTrailCamera?.(sessionId) ?? null;

  const [subView, setSubView] = useState<TrailSubView>("pipeline");
  const [turnScope, setTurnScope] = useState<TurnScope>("all");
  const [uiState, setUiState] = useState<TrailUiState>(emptyUiState);
  const [inspectorSelection, setInspectorSelection] = useState<TrailInspectorSelection | null>(null);
  const [zoomPct, setZoomPct] = useState(() => (savedCamera ? Math.round(savedCamera.zoom * 100) : 100));
  const [autoFollow, setAutoFollow] = useState(() => savedCamera?.autoFollow ?? true);
  const [showMinimap, setShowMinimap] = useState(true);
  const [liveNowMs, setLiveNowMs] = useState(() => Date.now());

  const stageHostRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<AgentTrailController | null>(null);
  const lastFocusSeqRef = useRef<number | null>(null);
  const autoFollowRef = useRef(autoFollow);
  autoFollowRef.current = autoFollow;

  useEffect(() => {
    const cam = actions.getTrailCamera?.(sessionId) ?? null;
    setUiState(emptyUiState());
    setInspectorSelection(null);
    setAutoFollow(cam?.autoFollow ?? true);
    if (cam) setZoomPct(Math.round(cam.zoom * 100));
  }, [actions, sessionId]);

  useEffect(() => {
    if (state.rightDrawerTab !== null) setInspectorSelection(null);
  }, [state.rightDrawerTab]);

  useEffect(() => {
    if (!state.isStreaming) return;
    setLiveNowMs(Date.now());
    const id = window.setInterval(() => setLiveNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [state.isStreaming]);

  const draft = state.streamingAssistant;
  const hasStreamingContent = Boolean(draft?.content.trim().length);

  const liveDraft = useMemo(
    () => draft
      ? {
          thinking: draft.thinking,
          content: draft.content,
          tool_calls: draft.toolCalls,
          steps: draft.steps ?? [],
          startedAtMs: draft.startedAtMs,
        }
      : null,
    [draft],
  );
  const summary = useMemo(
    () => deriveSessionTrace(state.messages, liveDraft, state.workspacePath, state.turnDurationsMs, liveNowMs),
    [state.messages, liveDraft, state.workspacePath, state.turnDurationsMs, liveNowMs],
  );
  const issues = useMemo(
    () => collectTrailIssues(summary, state.streamError, state.mode, state.workspacePath),
    [summary, state.streamError, state.mode, state.workspacePath],
  );

  const effectiveScope: TurnScope = summary.turns.length > 1 ? turnScope : "all";
  const board = useMemo(
    () => buildAgentTrailBoard(summary, state.activeSession, state.workspaceInfo, state.mode, effectiveScope, {
      hasStreamingContent, streamError: state.streamError, nowMs: liveNowMs,
    }),
    [summary, state.activeSession, state.workspaceInfo, state.mode, effectiveScope, hasStreamingContent, state.streamError, liveNowMs],
  );

  const selectedNodeId = inspectorSelection?.mode === "task" && inspectorSelection.taskId.startsWith("node:")
    ? inspectorSelection.taskId.slice(5)
    : null;
  const effectiveUiState = useMemo<TrailUiState>(
    () => ({
      ...uiState,
      selectedTaskId: inspectorSelection?.mode === "task" ? inspectorSelection.taskId : null,
      selectedNodeId,
    }),
    [uiState, inspectorSelection, selectedNodeId],
  );

  const boardRef = useRef(board);
  boardRef.current = board;
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const rightDrawerRef = useRef(state.rightDrawerTab);
  rightDrawerRef.current = state.rightDrawerTab;
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  const ensureRightDrawerClosed = useCallback(() => {
    if (rightDrawerRef.current !== null) actionsRef.current.openRightDrawer(null);
  }, []);

  const handleToggleNode = useCallback((nodeId: string) => {
    setUiState((prev) => {
      const node = boardRef.current.components.find((c) => c.id === nodeId);
      const isOpen = node ? isNodeUnfolded(boardRef.current, node, prev) : prev.openNodes.has(nodeId);
      const openNodes = new Set(prev.openNodes), closedNodes = new Set(prev.closedNodes);
      if (isOpen) { openNodes.delete(nodeId); closedNodes.add(nodeId); }
      else { closedNodes.delete(nodeId); openNodes.add(nodeId); }
      return { openNodes, closedNodes, unfoldAll: prev.unfoldAll };
    });
  }, []);

  const handleJumpToDiff = useCallback((filePath: string) => {
    setInspectorSelection(null);
    void actionsRef.current.jumpToDiffHunk(filePath);
  }, []);

  const handleInspectPayload = useCallback((taskId: string, payload: TrailInspectPayload) => {
    ensureRightDrawerClosed();
    setInspectorSelection({ mode: "task", taskId, payload });
  }, [ensureRightDrawerClosed]);

  const handleSelectNode = useCallback((node: TrailComponentNode) => {
    if (node.inspect) handleInspectPayload(`node:${node.id}`, node.inspect);
  }, [handleInspectPayload]);

  const handleSelectTask = useCallback((task: TrailTaskItem) => {
    if (task.inspect) handleInspectPayload(task.id, task.inspect);
  }, [handleInspectPayload]);

  const handleUserCameraAdjust = useCallback(() => {
    setAutoFollow(false);
    const cur = actionsRef.current.getTrailCamera?.(sessionIdRef.current);
    if (cur) actionsRef.current.saveTrailCamera?.(sessionIdRef.current, { ...cur, userAdjusted: true, autoFollow: false });
  }, []);

  const handleCameraChange = useCallback((cam: { zoom: number; panX: number; panY: number; userAdjusted: boolean }) => {
    actionsRef.current.saveTrailCamera?.(sessionIdRef.current, { ...cam, autoFollow: autoFollowRef.current });
  }, []);

  const callbacksRef = useRef<AgentTrailCallbacks>({
    onToggleNode: handleToggleNode,
    onSelectNode: handleSelectNode,
    onJumpToDiff: handleJumpToDiff,
    onSelectTask: handleSelectTask,
    onZoomChange: setZoomPct,
    onUserCameraAdjust: handleUserCameraAdjust,
    onCameraChange: handleCameraChange,
  });
  callbacksRef.current = {
    onToggleNode: handleToggleNode,
    onSelectNode: handleSelectNode,
    onJumpToDiff: handleJumpToDiff,
    onSelectTask: handleSelectTask,
    onZoomChange: setZoomPct,
    onUserCameraAdjust: handleUserCameraAdjust,
    onCameraChange: handleCameraChange,
  };

  useLayoutEffect(() => {
    if (subView !== "pipeline") {
      controllerRef.current?.destroy();
      controllerRef.current = null;
      return;
    }
    const host = stageHostRef.current;
    if (!host) return;
    const initCam = actionsRef.current.getTrailCamera?.(sessionId) ?? null;
    const ctrl = mountAgentTrailStage(host, callbacksRef.current, initCam);
    controllerRef.current = ctrl;
    return () => {
      ctrl.destroy();
      controllerRef.current = null;
    };
  }, [subView, sessionId]);

  useLayoutEffect(() => {
    if (subView === "pipeline") {
      controllerRef.current?.update(board, effectiveUiState, callbacksRef.current, {
        autoFollow,
        showMinimap: showMinimap && !embeddedInSplit,
      });
    }
  }, [subView, board, effectiveUiState, autoFollow, showMinimap, embeddedInSplit]);

  useEffect(() => {
    const f = state.trailFocusNode;
    if (!f || f.seq === lastFocusSeqRef.current) return;
    lastFocusSeqRef.current = f.seq;
    const targetId = f.nodeId || boardRef.current.activeNodeId;
    if (!targetId) return;
    setSubView("pipeline");
    controllerRef.current?.focusNode(targetId);
    const node = boardRef.current.components.find((c) => c.id === targetId);
    if (node?.inspect) handleInspectPayload(`node:${node.id}`, node.inspect);
  }, [state.trailFocusNode, handleInspectPayload]);

  const toggleInspectorMode = useCallback((mode: "prompt" | "issues") => {
    setInspectorSelection((prev) => {
      if (mode === "prompt" ? (prev?.mode === "prompt" && prev.focusTurnIndex == null) : prev?.mode === "issues") return null;
      ensureRightDrawerClosed();
      return { mode };
    });
  }, [ensureRightDrawerClosed]);

  const handleToggleAutoFollow = () => {
    const next = !autoFollow;
    setAutoFollow(next);
    const cur = actions.getTrailCamera?.(sessionId);
    if (cur) actions.saveTrailCamera?.(sessionId, { ...cur, autoFollow: next });
    if (next && board.activeNodeId) controllerRef.current?.focusNode(board.activeNodeId);
  };

  const { totals } = summary;
  const totalTokens = totals.inputTokens + totals.outputTokens;
  const pending = state.activeSession?.pending_interrupt;
  const showInlinePlanReview = !embeddedInSplit && pending?.kind === "plan_review" && state.rightDrawerTab !== "artifacts";
  const isTaskSelected = (id: string): boolean => inspectorSelection?.mode === "task" && inspectorSelection.taskId === id;

  return (
    <Layout
      height="fill"
      padding={0}
      header={
        <Section variant="section" dividers={["bottom"]} paddingInline={3} paddingBlock={2}>
          <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
            <StackItem size="fill">
              <HStack gap={1.5} wrap="wrap" vAlign="center">
                <StatusDot
                  variant={summary.isStreaming ? "accent" : pending ? "warning" : "neutral"}
                  label={summary.isStreaming ? "실행 중" : pending ? "승인 대기" : "대기"}
                  isPulsing={summary.isStreaming}
                />
                <Text type="label" weight="semibold" maxLines={1}>{board.hud.headline}</Text>
                <Badge label={`${totals.turnCount}턴 · ${totals.modelSteps}스텝`} variant="neutral" />
                {!embeddedInSplit && totals.totalDurationMs > 0 && <Badge label={formatDurationCompact(totals.totalDurationMs)} variant="neutral" />}
                {!embeddedInSplit && totalTokens > 0 && (
                  <Badge label={`${totals.inputTokens.toLocaleString()} in / ${totals.outputTokens.toLocaleString()} out tok`} variant="info" />
                )}
                {totals.subagentRuns > 0 && <Badge label={`서브에이전트 ${totals.subagentRuns}`} variant="purple" />}
                {totals.guardrailBlocks > 0 && <Badge label={`가드 차단 ${totals.guardrailBlocks}`} variant="warning" />}
              </HStack>
            </StackItem>
            <StackItem size="static">
              <HStack gap={1.5} vAlign="center" wrap="wrap">
                {summary.turns.length > 1 && (
                  <SegmentedControl label="Turn scope" size="sm" value={effectiveScope} onChange={(v) => setTurnScope(v as TurnScope)}>
                    <SegmentedControlItem value="all" label="전체" />
                    <SegmentedControlItem value="latest" label="최근 턴" />
                  </SegmentedControl>
                )}
                <Button
                  label="Prompt"
                  variant={inspectorSelection?.mode === "prompt" ? "primary" : "secondary"}
                  size="sm"
                  icon={<Icon icon={DocumentTextIcon} size="sm" />}
                  onClick={() => toggleInspectorMode("prompt")}
                />
                {issues.length > 0 && (
                  <Button
                    label="Inspect Issues"
                    variant={inspectorSelection?.mode === "issues" ? "primary" : "secondary"}
                    size="sm"
                    icon={<Icon icon={ExclamationTriangleIcon} size="sm" />}
                    endContent={<Badge label={String(issues.length)} variant="error" />}
                    onClick={() => toggleInspectorMode("issues")}
                  />
                )}
                <SegmentedControl label="Trail view mode" size="sm" value={subView} onChange={(v) => setSubView(v as TrailSubView)}>
                  <SegmentedControlItem value="pipeline" label="Pipeline" />
                  <SegmentedControlItem value="timeline" label="Timeline" />
                </SegmentedControl>
                {subView === "pipeline" && (
                  <HStack gap={1} vAlign="center">
                    <Button
                      label={autoFollow ? (embeddedInSplit ? "자동 추적" : "실시간 추적 ON") : (embeddedInSplit ? "화면 고정" : "화면 고정됨")}
                      tooltip={autoFollow ? "새 활성 노드로 자동 이동 중 (드래그·줌 시 자동 고정)" : "클릭하여 실시간 활성 노드 자동 추적 재개"}
                      variant={autoFollow ? "primary" : "secondary"}
                      size="sm"
                      onClick={handleToggleAutoFollow}
                    />
                    <IconButton
                      label="Focus active step"
                      tooltip="현재 실행/최신 노드로 이동"
                      variant="ghost"
                      size="sm"
                      icon={<Icon icon={ViewfinderCircleIcon} size="sm" />}
                      onClick={() => controllerRef.current?.focusNode(board.activeNodeId)}
                    />
                    <IconButton label="Zoom out" tooltip="축소" variant="ghost" size="sm" icon={<Icon icon={MagnifyingGlassMinusIcon} size="sm" />} onClick={() => controllerRef.current?.zoomBy(0.85)} />
                    <Badge label={`${zoomPct}%`} variant="neutral" />
                    <IconButton label="Zoom in" tooltip="확대" variant="ghost" size="sm" icon={<Icon icon={MagnifyingGlassPlusIcon} size="sm" />} onClick={() => controllerRef.current?.zoomBy(1.18)} />
                    <IconButton label="Fit pipeline" tooltip="전체 화면 맞춤" variant="ghost" size="sm" icon={<Icon icon={ArrowsPointingInIcon} size="sm" />} onClick={() => controllerRef.current?.fit()} />
                    {!embeddedInSplit && (
                      <IconButton
                        label="Toggle minimap"
                        tooltip={showMinimap ? "미니맵 숨기기" : "미니맵 보기"}
                        variant={showMinimap ? "secondary" : "ghost"}
                        size="sm"
                        icon={<Icon icon={MapIcon} size="sm" />}
                        onClick={() => setShowMinimap((p) => !p)}
                      />
                    )}
                    <Button
                      label={uiState.unfoldAll ? (embeddedInSplit ? "접기" : "모두 접기") : (embeddedInSplit ? "펼치기" : "모두 펼치기")}
                      variant="secondary"
                      size="sm"
                      onClick={() => setUiState((p) => ({ openNodes: new Set(), closedNodes: new Set(), unfoldAll: !p.unfoldAll }))}
                    />
                  </HStack>
                )}
              </HStack>
            </StackItem>
          </HStack>
        </Section>
      }
      content={
        subView === "pipeline" ? (
          <LayoutContent padding={2} isScrollable={false} label="Pipeline visualization stage">
            <ScrollableArea ref={stageHostRef} axis="both" overscroll="contain" height="100%" width="100%" label="AgentTrail pipeline canvas" />
          </LayoutContent>
        ) : (
          <LayoutContent padding={3} isScrollable label="Execution timeline">
            {summary.turns.length === 0 ? (
              <EmptyState
                isCompact
                icon={<Icon icon={SparklesIcon} size="md" color="secondary" />}
                title="아직 실행 기록이 없습니다"
                description="메시지를 입력하면 각 턴의 추론 스텝, 도구 입출력, 안전 가드 내역이 시간순으로 기록됩니다."
              />
            ) : (
              <VStack gap={3} width="100%">
                {summary.turns.map((turn) => (
                  <Section key={turn.assistantMessageId} variant="section" padding={3}>
                    <VStack gap={2} width="100%">
                      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
                        <HStack gap={1.5} vAlign="center">
                          {turn.isStreaming && <StatusDot variant="accent" label="실행 중" isPulsing />}
                          <Heading level={4}>{`Turn ${turn.turnIndex}`}</Heading>
                          <Badge label={formatDurationCompact(turn.durationMs)} variant="neutral" />
                        </HStack>
                        <HStack gap={1} vAlign="center" wrap="wrap">
                          {turn.inputTokens + turn.outputTokens > 0 && <Badge label={`${turn.inputTokens.toLocaleString()} in / ${turn.outputTokens.toLocaleString()} out`} variant="info" />}
                          {turn.verificationStamp === "passed" && <Badge label="Verified" variant="success" />}
                          {turn.verificationStamp === "failed" && <Badge label="Checks failed" variant="error" />}
                          <Button label="프롬프트 보기" variant="ghost" size="sm" onClick={() => { ensureRightDrawerClosed(); setInspectorSelection({ mode: "prompt", focusTurnIndex: turn.turnIndex }); }} />
                        </HStack>
                      </HStack>

                      {turn.userPrompt && <Text type="supporting" color="secondary" maxLines={2}>{turn.userPrompt}</Text>}

                      {turn.guardrails.map((g, idx) => (
                        <Banner
                          key={`${turn.turnIndex}-guard-${idx}`}
                          status="warning"
                          collapsible={false}
                          title={`${g.kind} intercepted ${g.toolName}`}
                          description={g.reason}
                          endContent={<Button label="상세 보기" variant="ghost" size="sm" onClick={() => handleInspectPayload(`tl-guard-${turn.turnIndex}-${idx}`, toGuardrailInspectPayload(g, turn.turnIndex, state.workspacePath))} />}
                        />
                      ))}

                      {turn.steps.length > 0 && (
                        <VStack gap={1} width="100%">
                          <Text type="label" weight="semibold">Model Inference Steps</Text>
                          <List density="compact" hasDividers={false}>
                            {turn.steps.map((step) => {
                              const stepId = `tl-step-${turn.turnIndex}-${step.step_index}`;
                              return (
                                <ListItem
                                  key={`${turn.turnIndex}-step-${step.step_index}`}
                                  label={`${step.subagent ? `[${step.subagent}] ` : ""}Step ${step.step_index} → ${step.tool_names.length > 0 ? step.tool_names.join(", ") : "final response"}`}
                                  description={step.input_tokens + step.output_tokens > 0 ? `${step.input_tokens} in / ${step.output_tokens} out tok` : undefined}
                                  isSelected={isTaskSelected(stepId)}
                                  onClick={() => handleInspectPayload(stepId, toReasoningInspectPayload(turn, step, [], state.workspacePath))}
                                  endContent={
                                    <HStack gap={1} vAlign="center">
                                      {step.has_thinking && <Badge label="think" variant="purple" />}
                                      <Badge label={formatDurationCompact(step.duration_ms)} variant="neutral" />
                                    </HStack>
                                  }
                                />
                              );
                            })}
                          </List>
                        </VStack>
                      )}

                      {turn.rootTools.length > 0 && (
                        <VStack gap={1} width="100%">
                          <Text type="label" weight="semibold">Tool & Subagent Execution</Text>
                          <List density="compact" hasDividers={false}>
                            {turn.rootTools.map((node, rIdx) => {
                              const rootId = `tl-root-${turn.turnIndex}-${node.record.id || rIdx}`;
                              return (
                                <Fragment key={node.record.id || `${node.record.name}-${node.targetSummary}`}>
                                  <ListItem
                                    label={node.record.name}
                                    description={node.targetSummary}
                                    isSelected={isTaskSelected(rootId)}
                                    onClick={() => handleInspectPayload(
                                      rootId,
                                      node.record.name === "task" ? toSubagentInspectPayload(node, turn.turnIndex, state.workspacePath) : toToolInspectPayload(node.record, state.workspacePath, turn.turnIndex),
                                    )}
                                    endContent={<ToolBadges durationMs={node.record.duration_ms} status={node.record.status} />}
                                  />
                                  {node.children.map((child) => {
                                    const childId = `tl-child-${turn.turnIndex}-${child.id}`;
                                    return (
                                      <ListItem
                                        key={child.id}
                                        label={`↳ ${child.subagent ?? "subagent"}: ${child.name}`}
                                        description={summarizeToolTarget(child, state.workspacePath)}
                                        isSelected={isTaskSelected(childId)}
                                        onClick={() => handleInspectPayload(childId, toToolInspectPayload(child, state.workspacePath, turn.turnIndex))}
                                        endContent={<ToolBadges durationMs={child.duration_ms} status={child.status} />}
                                      />
                                    );
                                  })}
                                </Fragment>
                              );
                            })}
                          </List>
                        </VStack>
                      )}
                    </VStack>
                  </Section>
                ))}
              </VStack>
            )}
          </LayoutContent>
        )
      }
      end={inspectorSelection ? (
        <TrailInspectorPanel
          selection={inspectorSelection}
          turns={summary.turns}
          issues={issues}
          onClose={() => setInspectorSelection(null)}
          onSelectPayload={handleInspectPayload}
          onJumpToDiff={handleJumpToDiff}
        />
      ) : undefined}
      footer={embeddedInSplit ? undefined : (
        <LayoutFooter padding={0} hasDivider>
          <Section variant="transparent" paddingInline={3} paddingBlock={2}>
            <VStack gap={2} width="100%">
              {showInlinePlanReview && pending && (
                <PlanReviewBanner
                  description={pending.summary ?? "구현 계획서를 검토한 뒤 Proceed 또는 취소(Cancel)를 선택해주세요."}
                  startAction={
                    <Button label="Open Plan" variant="secondary" size="sm"
                      onClick={() => { actions.setActiveArtifactTab("implementation_plan"); actions.openRightDrawer("artifacts"); }} />
                  }
                />
              )}
              <ShellApprovalCard />
              <Composer />
            </VStack>
          </Section>
        </LayoutFooter>
      )}
    />
  );
}
