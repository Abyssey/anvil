import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { ScrollableArea } from "@astryxdesign/core/ScrollableArea";
import { Section } from "@astryxdesign/core/Section";
import type { ChatMessage, RunMode, Session, StreamingAssistantDraft } from "@/features/sessions";
import type { WorkspaceInfo } from "@/features/workspace";
import { useTrailStore } from "../store";
import { mountAgentTrailStage, type AgentTrailCallbacks, type AgentTrailController } from "../trace/canvasRenderer";
import { buildAgentTrailBoard } from "../trace/executionDag";
import { isNodeUnfolded } from "../trace/graphLayout";
import { collectTrailIssues, deriveSessionTrace } from "../trace/sessionTrace";
import type { TrailComponentNode, TrailInspectPayload, TrailTaskItem, TrailUiState } from "../trace/types";
import { TrailCanvasDock } from "./TrailCanvasDock";
import { TrailHeaderToolbar, type TrailSubView, type TurnScope } from "./TrailHeaderToolbar";
import { TrailInspectorPanel, type TrailInspectorSelection } from "./TrailInspectorPanel";
import { TrailTimelineView } from "./TrailTimelineView";

const EMPTY_PINNED: readonly string[] = [];
const emptyUiState = (): TrailUiState => ({ openNodes: new Set(), closedNodes: new Set(), unfoldAll: false });

export interface AgentTrailViewProps {
  workspacePath: string;
  workspaceInfo: WorkspaceInfo | null;
  activeProjectId: string | null;
  activeSession: Session | null;
  messages: readonly ChatMessage[];
  turnDurationsMs: Readonly<Record<string, number>>;
  streamingAssistant: StreamingAssistantDraft | null;
  isStreaming: boolean;
  mode: RunMode;
  streamError: string | null;
  isRightDrawerOpen: boolean;
  trailFocusNode: { nodeId: string; seq: number } | null;
  pinnedSkills?: readonly string[];
  installedSkills: ReadonlyArray<{ scope: string; name: string }>;
  fetchProjectMemory?: (projectId: string) => Promise<{ content: string } | null>;
  onCloseRightDrawer: () => void;
  onJumpToDiff: (filePath: string) => void;
  footerContent?: ReactNode;
}

export function AgentTrailView({
  workspacePath, workspaceInfo, activeProjectId, activeSession, messages,
  turnDurationsMs, streamingAssistant, isStreaming, mode, streamError, isRightDrawerOpen,
  trailFocusNode, pinnedSkills = EMPTY_PINNED, installedSkills, fetchProjectMemory, onCloseRightDrawer, onJumpToDiff, footerContent,
}: AgentTrailViewProps) {
  const sessionId = activeSession?.id ?? "empty";
  const savedCamera = useTrailStore.getState().getTrailCamera(sessionId);

  const [subView, setSubView] = useState<TrailSubView>("pipeline");
  const [turnScope, setTurnScope] = useState<TurnScope>("all");
  const [uiState, setUiState] = useState<TrailUiState>(emptyUiState);
  const [inspectorSelection, setInspectorSelection] = useState<TrailInspectorSelection | null>(null);
  const [zoomPct, setZoomPct] = useState(() => (savedCamera ? Math.round(savedCamera.zoom * 100) : 100));
  const [autoFollow, setAutoFollow] = useState(() => savedCamera?.autoFollow ?? true);
  const [showMinimap, setShowMinimap] = useState(true);
  const [canShowMinimap, setCanShowMinimap] = useState(true);
  const [hudHost, setHudHost] = useState<HTMLElement | null>(null);
  const [liveNowMs, setLiveNowMs] = useState(() => Date.now());

  const stageHostRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<AgentTrailController | null>(null);
  const lastFocusSeqRef = useRef<number | null>(null);
  const autoFollowRef = useRef(autoFollow);
  autoFollowRef.current = autoFollow;

  useEffect(() => {
    const cam = useTrailStore.getState().getTrailCamera(sessionId);
    setUiState(emptyUiState());
    setInspectorSelection(null);
    setAutoFollow(cam?.autoFollow ?? true);
    if (cam) setZoomPct(Math.round(cam.zoom * 100));
  }, [sessionId]);

  useEffect(() => { if (isRightDrawerOpen) setInspectorSelection(null); }, [isRightDrawerOpen]);

  useEffect(() => {
    if (!isStreaming) return;
    setLiveNowMs(Date.now());
    const id = window.setInterval(() => setLiveNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isStreaming]);

  const hasStreamingContent = Boolean(streamingAssistant?.content.trim().length);
  const liveDraft = useMemo(
    () => streamingAssistant ? {
      thinking: streamingAssistant.thinking, content: streamingAssistant.content,
      tool_calls: streamingAssistant.toolCalls, steps: streamingAssistant.steps ?? [], startedAtMs: streamingAssistant.startedAtMs,
    } : null,
    [streamingAssistant],
  );
  const summary = useMemo(
    () => deriveSessionTrace(messages, liveDraft, workspacePath, turnDurationsMs, liveNowMs),
    [messages, liveDraft, workspacePath, turnDurationsMs, liveNowMs],
  );
  const issues = useMemo(
    () => collectTrailIssues(summary, streamError, mode, workspacePath),
    [summary, streamError, mode, workspacePath],
  );
  const effectiveScope: TurnScope = summary.turns.length > 1 ? turnScope : "all";
  const board = useMemo(
    () => buildAgentTrailBoard(summary, activeSession, workspaceInfo, mode, effectiveScope, { hasStreamingContent, streamError, nowMs: liveNowMs }),
    [summary, activeSession, workspaceInfo, mode, effectiveScope, hasStreamingContent, streamError, liveNowMs],
  );

  const selectedNodeId = inspectorSelection?.mode === "task" && inspectorSelection.taskId.startsWith("node:")
    ? inspectorSelection.taskId.slice(5)
    : null;
  const effectiveUiState = useMemo<TrailUiState>(
    () => ({ ...uiState, selectedTaskId: inspectorSelection?.mode === "task" ? inspectorSelection.taskId : null, selectedNodeId }),
    [uiState, inspectorSelection, selectedNodeId],
  );

  const boardRef = useRef(board); boardRef.current = board;
  const sessionIdRef = useRef(sessionId); sessionIdRef.current = sessionId;
  const rightDrawerOpenRef = useRef(isRightDrawerOpen); rightDrawerOpenRef.current = isRightDrawerOpen;
  const onCloseRightDrawerRef = useRef(onCloseRightDrawer); onCloseRightDrawerRef.current = onCloseRightDrawer;
  const onJumpToDiffRef = useRef(onJumpToDiff); onJumpToDiffRef.current = onJumpToDiff;

  const ensureRightDrawerClosed = useCallback(() => {
    if (rightDrawerOpenRef.current) onCloseRightDrawerRef.current();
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

  const handleJumpToDiff = useCallback((filePath: string) => { setInspectorSelection(null); onJumpToDiffRef.current(filePath); }, []);
  const handleInspectPayload = useCallback((taskId: string, payload: TrailInspectPayload) => {
    ensureRightDrawerClosed();
    setInspectorSelection({ mode: "task", taskId, payload });
  }, [ensureRightDrawerClosed]);
  const handleSelectNode = useCallback((n: TrailComponentNode) => { if (n.inspect) handleInspectPayload(`node:${n.id}`, n.inspect); }, [handleInspectPayload]);
  const handleSelectTask = useCallback((t: TrailTaskItem) => { if (t.inspect) handleInspectPayload(t.id, t.inspect); }, [handleInspectPayload]);
  const handleUserCameraAdjust = useCallback(() => {
    setAutoFollow(false);
    const cur = useTrailStore.getState().getTrailCamera(sessionIdRef.current);
    if (cur) useTrailStore.getState().saveTrailCamera(sessionIdRef.current, { ...cur, userAdjusted: true, autoFollow: false });
  }, []);
  const handleCameraChange = useCallback((cam: { zoom: number; panX: number; panY: number; userAdjusted: boolean }) => {
    useTrailStore.getState().saveTrailCamera(sessionIdRef.current, { ...cam, autoFollow: autoFollowRef.current });
  }, []);

  const callbacksRef = useRef<AgentTrailCallbacks>({
    onToggleNode: handleToggleNode, onSelectNode: handleSelectNode, onJumpToDiff: handleJumpToDiff,
    onSelectTask: handleSelectTask, onZoomChange: setZoomPct, onUserCameraAdjust: handleUserCameraAdjust,
    onCameraChange: handleCameraChange, onMinimapAvailableChange: setCanShowMinimap,
  });
  callbacksRef.current = {
    onToggleNode: handleToggleNode, onSelectNode: handleSelectNode, onJumpToDiff: handleJumpToDiff,
    onSelectTask: handleSelectTask, onZoomChange: setZoomPct, onUserCameraAdjust: handleUserCameraAdjust,
    onCameraChange: handleCameraChange, onMinimapAvailableChange: setCanShowMinimap,
  };

  useLayoutEffect(() => {
    if (subView !== "pipeline") {
      controllerRef.current?.destroy();
      controllerRef.current = null;
      setHudHost(null);
      return;
    }
    const host = stageHostRef.current;
    if (!host) return;
    const ctrl = mountAgentTrailStage(host, callbacksRef.current, useTrailStore.getState().getTrailCamera(sessionId));
    controllerRef.current = ctrl;
    setHudHost(ctrl.hudElement);
    return () => {
      ctrl.destroy();
      controllerRef.current = null;
      setHudHost(null);
    };
  }, [subView, sessionId]);

  const { totals } = summary;
  const hasActivity = summary.isStreaming || summary.turns.length > 0 || totals.modelSteps > 0;

  useLayoutEffect(() => {
    if (subView === "pipeline") {
      controllerRef.current?.update(board, effectiveUiState, callbacksRef.current, {
        autoFollow,
        showMinimap: showMinimap && hasActivity,
      });
    }
  }, [subView, board, effectiveUiState, autoFollow, showMinimap, hasActivity]);

  useEffect(() => {
    if (!trailFocusNode || trailFocusNode.seq === lastFocusSeqRef.current) return;
    lastFocusSeqRef.current = trailFocusNode.seq;
    const targetId = trailFocusNode.nodeId || boardRef.current.activeNodeId;
    if (!targetId) return;
    setSubView("pipeline");
    controllerRef.current?.focusNode(targetId);
    const node = boardRef.current.components.find((c) => c.id === targetId);
    if (node?.inspect) handleInspectPayload(`node:${node.id}`, node.inspect);
  }, [trailFocusNode, handleInspectPayload]);

  const toggleInspectorMode = useCallback((targetMode: "prompt" | "issues") => {
    setInspectorSelection((prev) => {
      if (targetMode === "prompt" ? (prev?.mode === "prompt" && prev.focusTurnIndex == null) : prev?.mode === "issues") return null;
      ensureRightDrawerClosed();
      return { mode: targetMode };
    });
  }, [ensureRightDrawerClosed]);

  const handleToggleAutoFollow = () => {
    const next = !autoFollow;
    setAutoFollow(next);
    const cur = useTrailStore.getState().getTrailCamera(sessionId);
    if (cur) useTrailStore.getState().saveTrailCamera(sessionId, { ...cur, autoFollow: next });
    if (next && board.activeNodeId) controllerRef.current?.focusNode(board.activeNodeId);
  };

  return (
    <>
      <Layout
        height="fill" padding={0}
        header={
          <TrailHeaderToolbar
            isStreaming={summary.isStreaming}
            hasPendingInterrupt={Boolean(activeSession?.pending_interrupt)}
            hasActivity={hasActivity}
            headline={board.hud.headline}
            turnCount={totals.turnCount} modelSteps={totals.modelSteps} totalDurationMs={totals.totalDurationMs}
            inputTokens={totals.inputTokens} outputTokens={totals.outputTokens}
            subagentRuns={totals.subagentRuns} guardrailBlocks={totals.guardrailBlocks}
            effectiveScope={effectiveScope} onScopeChange={setTurnScope}
            inspectorSelection={inspectorSelection} onToggleInspectorMode={toggleInspectorMode}
            issueCount={issues.length} subView={subView} onSubViewChange={setSubView}
          />
        }
        content={
          subView === "pipeline" ? (
            <LayoutContent padding={2} isScrollable={false} label="Pipeline visualization stage">
              <ScrollableArea ref={stageHostRef} axis="both" overscroll="contain" height="100%" width="100%" label="AgentTrail pipeline canvas" />
            </LayoutContent>
          ) : (
            <LayoutContent padding={3} isScrollable label="Execution timeline">
              <TrailTimelineView
                turns={summary.turns} workspacePath={workspacePath} inspectorSelection={inspectorSelection}
                onInspectPayload={handleInspectPayload}
                onInspectPromptTurn={(turnIndex) => { ensureRightDrawerClosed(); setInspectorSelection({ mode: "prompt", focusTurnIndex: turnIndex }); }}
              />
            </LayoutContent>
          )
        }
        end={
          inspectorSelection ? (
            <TrailInspectorPanel
              selection={inspectorSelection} turns={summary.turns} issues={issues}
              workspacePath={workspacePath} activeProjectId={activeProjectId} mode={mode}
              pinnedSkills={pinnedSkills} installedSkills={installedSkills} fetchProjectMemory={fetchProjectMemory}
              onClose={() => setInspectorSelection(null)} onSelectPayload={handleInspectPayload} onJumpToDiff={handleJumpToDiff}
            />
          ) : undefined
        }
        footer={
          !footerContent ? undefined : (
            <LayoutFooter padding={0} hasDivider><Section variant="transparent" paddingInline={3} paddingBlock={2}>{footerContent}</Section></LayoutFooter>
          )
        }
      />
      {subView === "pipeline" && hasActivity && hudHost
        ? createPortal(
            <TrailCanvasDock
              zoomPct={zoomPct}
              autoFollow={autoFollow}
              canShowMinimap={canShowMinimap}
              showMinimap={showMinimap}
              unfoldAll={uiState.unfoldAll}
              onZoomOut={() => controllerRef.current?.zoomBy(0.85)}
              onZoomIn={() => controllerRef.current?.zoomBy(1.18)}
              onFit={() => controllerRef.current?.fit()}
              onToggleAutoFollow={handleToggleAutoFollow}
              onToggleUnfoldAll={() =>
                setUiState((p) => ({ openNodes: new Set(), closedNodes: new Set(), unfoldAll: !p.unfoldAll }))
              }
              onToggleMinimap={() => setShowMinimap((p) => !p)}
            />,
            hudHost,
          )
        : null}
    </>
  );
}
