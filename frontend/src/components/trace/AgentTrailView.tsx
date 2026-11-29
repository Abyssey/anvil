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
  ArrowsPointingInIcon,
  DocumentTextIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassMinusIcon,
  MagnifyingGlassPlusIcon,
  SparklesIcon,
} from "@heroicons/react/24/outline";
import { useWorkspace } from "../../state/workspaceContext";
import {
  isNodeUnfolded,
  type TrailInspectPayload,
  type TrailTaskItem,
  type TrailUiState,
} from "../../utils/agenttrailGraph";
import {
  mountAgentTrailStage,
  type AgentTrailController,
} from "../../utils/agentTrailRenderer";
import {
  buildAgentTrailBoard,
  collectTrailIssues,
  deriveSessionTrace,
  formatDurationCompact,
  scrubArgsJson,
  scrubTraceText,
  summarizeToolTarget,
  toToolInspectPayload,
} from "../../utils/sessionTrace";
import { Composer } from "../chat/Composer";
import { ShellApprovalCard } from "../chat/ShellApprovalCard";
import {
  TrailInspectorPanel,
  type TrailInspectorSelection,
} from "./TrailInspectorPanel";

type TrailSubView = "pipeline" | "timeline";
type TurnScope = "all" | "latest";

function statusBadgeVariant(status: string): "success" | "warning" | "error" | "info" | "neutral" {
  if (status === "success") return "success";
  if (status === "error") return "error";
  if (status === "running") return "info";
  if (status === "cancelled") return "warning";
  return "neutral";
}

function emptyUiState(): TrailUiState {
  return {
    openNodes: new Set(),
    closedNodes: new Set(),
    unfoldAll: false,
  };
}

export function AgentTrailView() {
  const { state, actions } = useWorkspace();
  const [subView, setSubView] = useState<TrailSubView>("pipeline");
  const [turnScope, setTurnScope] = useState<TurnScope>("all");
  const [uiState, setUiState] = useState<TrailUiState>(emptyUiState);
  const [inspectorSelection, setInspectorSelection] = useState<TrailInspectorSelection | null>(null);
  const [zoomPct, setZoomPct] = useState(100);

  const stageHostRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<AgentTrailController | null>(null);

  const sessionId = state.activeSession?.id ?? "empty";
  useEffect(() => {
    setUiState(emptyUiState());
    setInspectorSelection(null);
  }, [sessionId]);

  useEffect(() => {
    if (state.rightDrawerTab !== null) {
      setInspectorSelection(null);
    }
  }, [state.rightDrawerTab]);

  const streamingTools = state.streamingAssistant?.toolCalls;
  const streamingSteps = state.streamingAssistant?.steps;
  const streamingStart = state.streamingAssistant?.startedAtMs;
  const hasStreamingContent = Boolean(state.streamingAssistant?.content.trim().length);

  const liveDraft = useMemo(
    () =>
      streamingTools !== undefined && streamingStart !== undefined
        ? {
            thinking: "",
            content: "",
            tool_calls: streamingTools,
            steps: streamingSteps ?? [],
            startedAtMs: streamingStart,
          }
        : null,
    [streamingTools, streamingSteps, streamingStart],
  );

  const summary = useMemo(
    () =>
      deriveSessionTrace(
        state.messages,
        liveDraft,
        state.workspacePath,
        state.turnDurationsMs,
      ),
    [state.messages, liveDraft, state.workspacePath, state.turnDurationsMs],
  );

  const issues = useMemo(
    () => collectTrailIssues(summary, state.streamError, state.mode, state.workspacePath),
    [summary, state.streamError, state.mode, state.workspacePath],
  );

  const effectiveScope: TurnScope = summary.turns.length > 1 ? turnScope : "all";
  const board = useMemo(
    () =>
      buildAgentTrailBoard(
        summary,
        state.activeSession,
        state.workspaceInfo,
        state.mode,
        effectiveScope,
        { hasStreamingContent, streamError: state.streamError },
      ),
    [
      summary,
      state.activeSession,
      state.workspaceInfo,
      state.mode,
      effectiveScope,
      hasStreamingContent,
      state.streamError,
    ],
  );

  const effectiveUiState = useMemo<TrailUiState>(
    () => ({
      ...uiState,
      selectedTaskId:
        inspectorSelection?.mode === "task" ? inspectorSelection.taskId : null,
    }),
    [uiState, inspectorSelection],
  );

  const boardRef = useRef(board);
  boardRef.current = board;

  const ensureRightDrawerClosed = useCallback(() => {
    if (state.rightDrawerTab !== null) {
      actions.openRightDrawer(null);
    }
  }, [actions, state.rightDrawerTab]);

  const handleToggleNode = useCallback((nodeId: string) => {
    setUiState((prev) => {
      const node = boardRef.current.components.find((c) => c.id === nodeId);
      const currentlyOpen = node
        ? isNodeUnfolded(boardRef.current, node, prev)
        : prev.openNodes.has(nodeId);
      const nextOpen = new Set(prev.openNodes);
      const nextClosed = new Set(prev.closedNodes);
      if (currentlyOpen) {
        nextOpen.delete(nodeId);
        nextClosed.add(nodeId);
      } else {
        nextClosed.delete(nodeId);
        nextOpen.add(nodeId);
      }
      return {
        openNodes: nextOpen,
        closedNodes: nextClosed,
        unfoldAll: prev.unfoldAll,
      };
    });
  }, []);

  const handleToggleUnfoldAll = useCallback(() => {
    setUiState((prev) => ({
      openNodes: new Set(),
      closedNodes: new Set(),
      unfoldAll: !prev.unfoldAll,
    }));
  }, []);

  const handleJumpToDiff = useCallback(
    (filePath: string) => {
      setInspectorSelection(null);
      void actions.jumpToDiffHunk(filePath);
    },
    [actions],
  );

  const handleInspectPayload = useCallback(
    (taskId: string, payload: TrailInspectPayload) => {
      ensureRightDrawerClosed();
      setInspectorSelection({ mode: "task", taskId, payload });
    },
    [ensureRightDrawerClosed],
  );

  const handleSelectTask = useCallback(
    (task: TrailTaskItem) => {
      if (!task.inspect) return;
      handleInspectPayload(task.id, task.inspect);
    },
    [handleInspectPayload],
  );

  const handleOpenPromptInspector = useCallback(() => {
    setInspectorSelection((prev) => {
      if (prev?.mode === "prompt" && prev.focusTurnIndex == null) {
        return null;
      }
      ensureRightDrawerClosed();
      return { mode: "prompt" };
    });
  }, [ensureRightDrawerClosed]);

  const handleOpenIssuesInspector = useCallback(() => {
    setInspectorSelection((prev) => {
      if (prev?.mode === "issues") {
        return null;
      }
      ensureRightDrawerClosed();
      return { mode: "issues" };
    });
  }, [ensureRightDrawerClosed]);

  useLayoutEffect(() => {
    if (subView !== "pipeline") {
      controllerRef.current?.destroy();
      controllerRef.current = null;
      return;
    }
    const host = stageHostRef.current;
    if (!host) return;

    const controller = mountAgentTrailStage(host, {
      onToggleNode: handleToggleNode,
      onJumpToDiff: handleJumpToDiff,
      onSelectTask: handleSelectTask,
      onZoomChange: setZoomPct,
    });
    controllerRef.current = controller;

    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
  }, [subView, handleJumpToDiff, handleToggleNode, handleSelectTask]);

  useLayoutEffect(() => {
    if (subView !== "pipeline") return;
    controllerRef.current?.update(board, effectiveUiState, {
      onToggleNode: handleToggleNode,
      onJumpToDiff: handleJumpToDiff,
      onSelectTask: handleSelectTask,
      onZoomChange: setZoomPct,
    });
  }, [subView, board, effectiveUiState, handleJumpToDiff, handleToggleNode, handleSelectTask]);

  const { totals } = summary;
  const totalTokens = totals.inputTokens + totals.outputTokens;
  const pending = state.activeSession?.pending_interrupt;
  const showInlinePlanReview =
    pending?.kind === "plan_review" && state.rightDrawerTab !== "artifacts";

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
                  variant={summary.isStreaming ? "accent" : "neutral"}
                  label={summary.isStreaming ? "Agent running" : "Idle"}
                  isPulsing={summary.isStreaming}
                />
                <Badge
                  label={`${totals.turnCount} ${totals.turnCount === 1 ? "turn" : "turns"} · ${totals.modelSteps} ${totals.modelSteps === 1 ? "step" : "steps"}`}
                  variant="neutral"
                />
                <Badge label={formatDurationCompact(totals.totalDurationMs)} variant="neutral" />
                {totalTokens > 0 && (
                  <Badge
                    label={`${totals.inputTokens.toLocaleString()} in / ${totals.outputTokens.toLocaleString()} out tok`}
                    variant="info"
                  />
                )}
                <Badge
                  label={`${totals.filesRead} read · ${totals.filesEdited} edited`}
                  variant={totals.filesEdited > 0 ? "success" : "neutral"}
                />
                {totals.subagentRuns > 0 && (
                  <Badge label={`${totals.subagentRuns} subagent`} variant="purple" />
                )}
                {totals.guardrailBlocks > 0 && (
                  <Badge label={`${totals.guardrailBlocks} guardrail`} variant="warning" />
                )}
                {state.streamError?.trim() && <Badge label="stream error" variant="error" />}
              </HStack>
            </StackItem>

            <StackItem size="static">
              <HStack gap={1.5} vAlign="center">
                {summary.turns.length > 1 && (
                  <SegmentedControl
                    label="Turn scope"
                    size="sm"
                    value={effectiveScope}
                    onChange={(v) => setTurnScope(v as TurnScope)}
                  >
                    <SegmentedControlItem value="all" label="All" />
                    <SegmentedControlItem value="latest" label="Latest" />
                  </SegmentedControl>
                )}

                <Button
                  label="Prompt"
                  variant={inspectorSelection?.mode === "prompt" ? "primary" : "secondary"}
                  size="sm"
                  icon={<Icon icon={DocumentTextIcon} size="sm" />}
                  onClick={handleOpenPromptInspector}
                />

                {issues.length > 0 && (
                  <Button
                    label="Inspect Issues"
                    variant={inspectorSelection?.mode === "issues" ? "primary" : "secondary"}
                    size="sm"
                    icon={<Icon icon={ExclamationTriangleIcon} size="sm" />}
                    endContent={<Badge label={String(issues.length)} variant="error" />}
                    onClick={handleOpenIssuesInspector}
                  />
                )}

                <SegmentedControl
                  label="Trail view mode"
                  size="sm"
                  value={subView}
                  onChange={(v) => setSubView(v as TrailSubView)}
                >
                  <SegmentedControlItem value="pipeline" label="Pipeline" />
                  <SegmentedControlItem value="timeline" label="Timeline" />
                </SegmentedControl>

                {subView === "pipeline" && (
                  <HStack gap={1} vAlign="center">
                    <IconButton
                      label="Zoom out"
                      tooltip="Zoom out"
                      variant="ghost"
                      size="sm"
                      icon={<Icon icon={MagnifyingGlassMinusIcon} size="sm" />}
                      onClick={() => controllerRef.current?.zoomBy(0.85)}
                    />
                    <Badge label={`${zoomPct}%`} variant="neutral" />
                    <IconButton
                      label="Zoom in"
                      tooltip="Zoom in"
                      variant="ghost"
                      size="sm"
                      icon={<Icon icon={MagnifyingGlassPlusIcon} size="sm" />}
                      onClick={() => controllerRef.current?.zoomBy(1.18)}
                    />
                    <IconButton
                      label="Fit pipeline"
                      tooltip="Fit pipeline"
                      variant="ghost"
                      size="sm"
                      icon={<Icon icon={ArrowsPointingInIcon} size="sm" />}
                      onClick={() => controllerRef.current?.fit()}
                    />
                    <Button
                      label={uiState.unfoldAll ? "Collapse All" : "Unfold All"}
                      variant="secondary"
                      size="sm"
                      onClick={handleToggleUnfoldAll}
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
            <VStack height="100%" minHeight={0} width="100%" gap={2}>
              {state.streamError?.trim() && (
                <Banner
                  status="error"
                  collapsible={false}
                  title="Execution error"
                  description={state.streamError}
                  endContent={
                    <Button
                      label="Inspect Error"
                      variant="secondary"
                      size="sm"
                      onClick={handleOpenIssuesInspector}
                    />
                  }
                />
              )}
              <ScrollableArea
                ref={stageHostRef}
                axis="both"
                overscroll="contain"
                height="100%"
                width="100%"
                label="AgentTrail pipeline canvas"
              />
            </VStack>
          </LayoutContent>
        ) : (
          <LayoutContent padding={3} isScrollable label="Execution timeline">
            {summary.turns.length === 0 && !state.streamError?.trim() ? (
              <EmptyState
                isCompact
                icon={<Icon icon={SparklesIcon} size="md" color="secondary" />}
                title="No execution timeline yet"
                description="Send a prompt below in Ask, Plan, or Auto mode to trace live model inference steps, tool calls, and guardrail interventions."
              />
            ) : (
              <VStack gap={3}>
                {state.streamError?.trim() && (
                  <Banner
                    status="error"
                    collapsible={false}
                    title="Execution error"
                    description={state.streamError}
                    endContent={
                      <Button
                        label="Inspect Error"
                        variant="secondary"
                        size="sm"
                        onClick={handleOpenIssuesInspector}
                      />
                    }
                  />
                )}
                {summary.turns.map((turn) => (
                  <Section key={turn.assistantMessageId} variant="section" padding={3}>
                    <VStack gap={2}>
                      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
                        <HStack gap={1.5} vAlign="center">
                          {turn.isStreaming && (
                            <StatusDot variant="accent" label="Streaming turn" isPulsing />
                          )}
                          <Heading level={4}>{`Turn ${turn.turnIndex}`}</Heading>
                          <Badge label={formatDurationCompact(turn.durationMs)} variant="neutral" />
                        </HStack>
                        <HStack gap={1} vAlign="center" wrap="wrap">
                          {turn.inputTokens + turn.outputTokens > 0 && (
                            <Badge
                              label={`${turn.inputTokens.toLocaleString()} in / ${turn.outputTokens.toLocaleString()} out`}
                              variant="info"
                            />
                          )}
                          {turn.verificationStamp === "passed" && (
                            <Badge label="Verified" variant="success" />
                          )}
                          {turn.verificationStamp === "failed" && (
                            <Badge label="Checks failed" variant="error" />
                          )}
                          <Button
                            label="Prompt"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              ensureRightDrawerClosed();
                              setInspectorSelection({
                                mode: "prompt",
                                focusTurnIndex: turn.turnIndex,
                              });
                            }}
                          />
                        </HStack>
                      </HStack>

                      {turn.userPrompt && (
                        <Text type="supporting" color="secondary" maxLines={2}>
                          {turn.userPrompt}
                        </Text>
                      )}

                      {turn.guardrails.map((g, idx) => (
                        <Banner
                          key={`${turn.turnIndex}-guard-${idx}`}
                          status="warning"
                          collapsible={false}
                          title={`${g.kind} intercepted ${g.toolName}`}
                          description={g.reason}
                          endContent={
                            <Button
                              label="Inspect"
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                handleInspectPayload(`tl-guard-${turn.turnIndex}-${idx}`, {
                                  kind: "guardrail",
                                  turnIndex: turn.turnIndex,
                                  guardrailKind: g.kind,
                                  toolName: g.toolName,
                                  reason: g.reason,
                                  command: g.command,
                                  argsJson: scrubArgsJson(g.args),
                                  fullOutput: g.fullOutput,
                                  durationMs: g.durationMs ?? null,
                                })
                              }
                            />
                          }
                        />
                      ))}

                      {turn.steps.length > 0 && (
                        <VStack gap={1}>
                          <Text type="label" weight="semibold">
                            Model Inference Steps
                          </Text>
                          <List density="compact" hasDividers={false}>
                            {turn.steps.map((step) => {
                              const toolsLabel =
                                step.tool_names.length > 0
                                  ? step.tool_names.join(", ")
                                  : "final response";
                              const prefix = step.subagent ? `[${step.subagent}] ` : "";
                              const tokDesc =
                                step.input_tokens + step.output_tokens > 0
                                  ? `${step.input_tokens} in / ${step.output_tokens} out tok`
                                  : undefined;
                              const stepId = `tl-step-${turn.turnIndex}-${step.step_index}`;
                              return (
                                <ListItem
                                  key={`${turn.turnIndex}-step-${step.step_index}`}
                                  label={`${prefix}Step ${step.step_index} → ${toolsLabel}`}
                                  description={tokDesc}
                                  isSelected={
                                    inspectorSelection?.mode === "task" &&
                                    inspectorSelection.taskId === stepId
                                  }
                                  onClick={() =>
                                    handleInspectPayload(stepId, {
                                      kind: "reasoning",
                                      turnIndex: turn.turnIndex,
                                      stepIndex: step.step_index,
                                      thinking: turn.thinking,
                                      assistantContent: turn.assistantContent,
                                      userPrompt: turn.userPrompt,
                                      inputTokens: step.input_tokens,
                                      outputTokens: step.output_tokens,
                                      durationMs: step.duration_ms,
                                      toolNames: [...step.tool_names],
                                      subagent: step.subagent ?? null,
                                    })
                                  }
                                  endContent={
                                    <HStack gap={1} vAlign="center">
                                      {step.has_thinking && <Badge label="think" variant="purple" />}
                                      <Badge
                                        label={formatDurationCompact(step.duration_ms)}
                                        variant="neutral"
                                      />
                                    </HStack>
                                  }
                                />
                              );
                            })}
                          </List>
                        </VStack>
                      )}

                      {turn.rootTools.length > 0 && (
                        <VStack gap={1}>
                          <Text type="label" weight="semibold">
                            Tool & Subagent Execution
                          </Text>
                          <List density="compact" hasDividers={false}>
                            {turn.rootTools.map((node, rIdx) => {
                              const rootId = `tl-root-${turn.turnIndex}-${node.record.id || rIdx}`;
                              const handleSelectRoot = () => {
                                if (node.record.name === "task") {
                                  const rawType =
                                    typeof node.record.args?.subagent_type === "string"
                                      ? node.record.args.subagent_type.trim()
                                      : "subagent";
                                  const desc =
                                    typeof node.record.args?.description === "string" &&
                                    node.record.args.description.trim()
                                      ? node.record.args.description.trim()
                                      : node.targetSummary;
                                  handleInspectPayload(rootId, {
                                    kind: "subagent",
                                    turnIndex: turn.turnIndex,
                                    subagentType: rawType || "subagent",
                                    description: scrubTraceText(desc),
                                    argsJson: scrubArgsJson(node.record.args),
                                    output: scrubTraceText(node.record.output || ""),
                                    status: node.record.status,
                                    durationMs: node.record.duration_ms ?? null,
                                    childCalls: node.children.map((child) => ({
                                      id: child.id,
                                      name: child.name,
                                      status: child.status,
                                      target: summarizeToolTarget(child, state.workspacePath),
                                      argsJson: scrubArgsJson(child.args),
                                      output: scrubTraceText(child.output || ""),
                                      durationMs: child.duration_ms ?? null,
                                    })),
                                  });
                                  return;
                                }
                                handleInspectPayload(
                                  rootId,
                                  toToolInspectPayload(
                                    node.record,
                                    state.workspacePath,
                                    turn.turnIndex,
                                  ),
                                );
                              };

                              return (
                                <Fragment
                                  key={node.record.id || `${node.record.name}-${node.targetSummary}`}
                                >
                                  <ListItem
                                    label={node.record.name}
                                    description={node.targetSummary}
                                    isSelected={
                                      inspectorSelection?.mode === "task" &&
                                      inspectorSelection.taskId === rootId
                                    }
                                    onClick={handleSelectRoot}
                                    endContent={
                                      <HStack gap={1} vAlign="center">
                                        {node.record.duration_ms != null && (
                                          <Badge
                                            label={formatDurationCompact(node.record.duration_ms)}
                                            variant="neutral"
                                          />
                                        )}
                                        <Badge
                                          label={node.record.status}
                                          variant={statusBadgeVariant(node.record.status)}
                                        />
                                      </HStack>
                                    }
                                  />
                                  {node.children.map((child) => {
                                    const childId = `tl-child-${turn.turnIndex}-${child.id}`;
                                    return (
                                      <ListItem
                                        key={child.id}
                                        label={`↳ ${child.subagent ?? "subagent"}: ${child.name}`}
                                        description={summarizeToolTarget(child, state.workspacePath)}
                                        isSelected={
                                          inspectorSelection?.mode === "task" &&
                                          inspectorSelection.taskId === childId
                                        }
                                        onClick={() =>
                                          handleInspectPayload(
                                            childId,
                                            toToolInspectPayload(
                                              child,
                                              state.workspacePath,
                                              turn.turnIndex,
                                            ),
                                          )
                                        }
                                        endContent={
                                          <HStack gap={1} vAlign="center">
                                            {child.duration_ms != null && (
                                              <Badge
                                                label={formatDurationCompact(child.duration_ms)}
                                                variant="neutral"
                                              />
                                            )}
                                            <Badge
                                              label={child.status}
                                              variant={statusBadgeVariant(child.status)}
                                            />
                                          </HStack>
                                        }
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
      end={
        inspectorSelection ? (
          <TrailInspectorPanel
            selection={inspectorSelection}
            turns={summary.turns}
            issues={issues}
            onClose={() => setInspectorSelection(null)}
            onSelectPayload={handleInspectPayload}
            onJumpToDiff={handleJumpToDiff}
          />
        ) : undefined
      }
      footer={
        <LayoutFooter padding={0} hasDivider>
          <Section variant="transparent" paddingInline={3} paddingBlock={2}>
            <VStack gap={2} width="100%">
              {showInlinePlanReview && pending && (
                <Banner
                  status="info"
                  collapsible={false}
                  title="Plan ready for review"
                  description={
                    pending.summary ?? "Open the implementation plan to review or proceed."
                  }
                >
                  <HStack gap={2} hAlign="end">
                    <Button
                      label="Open Plan"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        actions.setActiveArtifactTab("implementation_plan");
                        actions.openRightDrawer("artifacts");
                      }}
                    />
                    <Button
                      label="Cancel"
                      variant="ghost"
                      size="sm"
                      isDisabled={state.isStreaming}
                      onClick={() => void actions.resumeInterrupt("deny")}
                    />
                    <Button
                      label="Proceed"
                      variant="primary"
                      size="sm"
                      isDisabled={state.isStreaming}
                      onClick={() => void actions.resumeInterrupt("approve")}
                    />
                  </HStack>
                </Banner>
              )}
              <ShellApprovalCard />
              <Composer />
            </VStack>
          </Section>
        </LayoutFooter>
      }
    />
  );
}
