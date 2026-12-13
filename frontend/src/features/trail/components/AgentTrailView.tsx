import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Section } from "@astryxdesign/core/Section";
import { VStack } from "@astryxdesign/core/Layout";
import {
  useSessionsStore,
  type ChatMessage,
  type RunMode,
  type Session,
  type StreamingAssistantDraft,
} from "@/features/sessions";
import type { WorkspaceInfo } from "@/features/workspace";
import { useTrailStore } from "../store";
import { collectTrailIssues, deriveSessionTrace } from "../trace/sessionTrace";
import type { TrailInspectPayload } from "../trace/types";
import { buildWaterfallTurns, deriveRunTelemetry } from "../trace/waterfall";
import { TrailHeaderToolbar, type TurnScope } from "./TrailHeaderToolbar";
import { TrailInspectorPanel, type TrailInspectorSelection } from "./TrailInspectorPanel";
import { TrailWaterfallView } from "./TrailWaterfallView";

const EMPTY_PINNED: readonly string[] = [];

export interface AgentTrailViewProps {
  workspacePath: string;
  workspaceInfo: WorkspaceInfo | null;
  activeProjectId: string | null;
  activeSession: Session | null;
  messages: readonly ChatMessage[];
  turnDurationsMs: Readonly<Record<string, number>>;
  streamingAssistant?: StreamingAssistantDraft | null;
  isStreaming: boolean;
  mode: RunMode;
  streamError: string | null;
  isRightDrawerOpen: boolean;
  trailFocusNode?: { nodeId: string; seq: number } | null;
  contextWindowLimit?: number;
  pinnedSkills?: readonly string[];
  installedSkills: ReadonlyArray<{ scope: string; name: string }>;
  fetchProjectMemory?: (
    projectId: string,
    signal?: AbortSignal,
  ) => Promise<{ content: string } | null>;
  onCloseRightDrawer: () => void;
  onJumpToDiff: (filePath: string) => void;
  footerContent?: ReactNode;
}

export function AgentTrailView({
  workspacePath,
  workspaceInfo: _workspaceInfo,
  activeProjectId,
  activeSession,
  messages,
  turnDurationsMs,
  streamingAssistant: streamingAssistantProp,
  isStreaming,
  mode,
  streamError,
  isRightDrawerOpen,
  trailFocusNode,
  contextWindowLimit = 128_000,
  pinnedSkills = EMPTY_PINNED,
  installedSkills,
  fetchProjectMemory,
  onCloseRightDrawer,
  onJumpToDiff,
  footerContent,
}: AgentTrailViewProps) {
  const storeStreaming = useSessionsStore((s) => s.streamingAssistant);
  const streamingAssistant =
    streamingAssistantProp !== undefined ? streamingAssistantProp : storeStreaming;
  const sessionId = activeSession?.id ?? "empty";
  const spanFilter = useTrailStore((s) => s.spanFilter);
  const setSpanFilter = useTrailStore((s) => s.setSpanFilter);

  const [turnScope, setTurnScope] = useState<TurnScope>("all");
  const [inspectorSelection, setInspectorSelection] = useState<TrailInspectorSelection | null>(null);
  const [liveNowMs, setLiveNowMs] = useState(() => Date.now());
  const lastFocusSeqRef = useRef<number | null>(null);

  useEffect(() => {
    setInspectorSelection(null);
  }, [sessionId]);

  useEffect(() => {
    if (isRightDrawerOpen) setInspectorSelection(null);
  }, [isRightDrawerOpen]);

  useEffect(() => {
    if (!isStreaming) return;
    setLiveNowMs(Date.now());
    const id = window.setInterval(() => setLiveNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isStreaming]);

  const persistedSummary = useMemo(
    () => deriveSessionTrace(messages, null, workspacePath, turnDurationsMs, 0),
    [messages, workspacePath, turnDurationsMs],
  );
  const liveDraft = useMemo(
    () =>
      streamingAssistant
        ? {
            thinking: streamingAssistant.thinking,
            content: streamingAssistant.content,
            tool_calls: streamingAssistant.toolCalls,
            steps: streamingAssistant.steps ?? [],
            startedAtMs: streamingAssistant.startedAtMs,
          }
        : null,
    [streamingAssistant],
  );
  const lastUserMessages = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === "user") return [messages[i]];
    }
    return [];
  }, [messages]);
  const summary = useMemo(() => {
    if (!liveDraft) return persistedSummary;
    const liveOnly = deriveSessionTrace(lastUserMessages, liveDraft, workspacePath, {}, liveNowMs);
    const liveTurn = liveOnly.turns[0];
    if (!liveTurn) return persistedSummary;
    const adjustedLive = { ...liveTurn, turnIndex: persistedSummary.turns.length + 1 };
    const turns = [...persistedSummary.turns, adjustedLive];
    return {
      isStreaming: true,
      modules: persistedSummary.modules,
      turns,
      totals: {
        turnCount: turns.length,
        modelSteps: persistedSummary.totals.modelSteps + liveOnly.totals.modelSteps,
        totalDurationMs: persistedSummary.totals.totalDurationMs + adjustedLive.durationMs,
        inputTokens: persistedSummary.totals.inputTokens + adjustedLive.inputTokens,
        outputTokens: persistedSummary.totals.outputTokens + adjustedLive.outputTokens,
        toolCalls: persistedSummary.totals.toolCalls + liveOnly.totals.toolCalls,
        subagentRuns: persistedSummary.totals.subagentRuns + liveOnly.totals.subagentRuns,
        filesRead: Math.max(persistedSummary.totals.filesRead, liveOnly.totals.filesRead),
        filesEdited: Math.max(persistedSummary.totals.filesEdited, liveOnly.totals.filesEdited),
        guardrailBlocks: persistedSummary.totals.guardrailBlocks + liveOnly.totals.guardrailBlocks,
      },
    };
  }, [persistedSummary, liveDraft, lastUserMessages, workspacePath, liveNowMs]);
  const issues = useMemo(
    () => collectTrailIssues(summary, streamError, mode, workspacePath),
    [summary, streamError, mode, workspacePath],
  );
  const effectiveScope: TurnScope = summary.turns.length > 1 ? turnScope : "all";
  const waterfallTurns = useMemo(
    () =>
      buildWaterfallTurns(
        summary,
        effectiveScope,
        spanFilter,
        workspacePath,
        activeSession?.pending_interrupt,
      ),
    [summary, effectiveScope, spanFilter, workspacePath, activeSession?.pending_interrupt],
  );
  const telemetry = useMemo(
    () =>
      deriveRunTelemetry(
        summary,
        waterfallTurns,
        issues.length,
        activeSession?.pending_interrupt,
        contextWindowLimit,
      ),
    [summary, waterfallTurns, issues.length, activeSession?.pending_interrupt, contextWindowLimit],
  );

  const rightDrawerOpenRef = useRef(isRightDrawerOpen);
  rightDrawerOpenRef.current = isRightDrawerOpen;
  const onCloseRightDrawerRef = useRef(onCloseRightDrawer);
  onCloseRightDrawerRef.current = onCloseRightDrawer;
  const onJumpToDiffRef = useRef(onJumpToDiff);
  onJumpToDiffRef.current = onJumpToDiff;

  const ensureRightDrawerClosed = useCallback(() => {
    if (rightDrawerOpenRef.current) onCloseRightDrawerRef.current();
  }, []);

  const handleJumpToDiff = useCallback((filePath: string) => {
    setInspectorSelection(null);
    onJumpToDiffRef.current(filePath);
  }, []);

  const handleInspectPayload = useCallback(
    (taskId: string, payload: TrailInspectPayload) => {
      ensureRightDrawerClosed();
      setInspectorSelection({ mode: "task", taskId, payload });
    },
    [ensureRightDrawerClosed],
  );

  const toggleInspectorMode = useCallback(
    (targetMode: "prompt" | "issues") => {
      setInspectorSelection((prev) => {
        if (
          targetMode === "prompt"
            ? prev?.mode === "prompt" && prev.focusTurnIndex == null
            : prev?.mode === "issues"
        ) {
          return null;
        }
        ensureRightDrawerClosed();
        return { mode: targetMode };
      });
    },
    [ensureRightDrawerClosed],
  );

  useEffect(() => {
    if (!trailFocusNode || trailFocusNode.seq === lastFocusSeqRef.current) return;
    lastFocusSeqRef.current = trailFocusNode.seq;
    if (trailFocusNode.nodeId === "issues" && issues.length > 0) {
      ensureRightDrawerClosed();
      setInspectorSelection({ mode: "issues" });
    }
  }, [trailFocusNode, issues.length, ensureRightDrawerClosed]);

  const { totals } = summary;
  const hasActivity = summary.isStreaming || summary.turns.length > 0 || totals.modelSteps > 0;

  return (
    <Layout
      height="fill"
      padding={0}
      header={
        <TrailHeaderToolbar
          isStreaming={summary.isStreaming}
          hasPendingInterrupt={Boolean(activeSession?.pending_interrupt)}
          hasActivity={hasActivity}
          headline={telemetry.headline}
          turnCount={totals.turnCount}
          modelSteps={totals.modelSteps}
          totalDurationMs={totals.totalDurationMs}
          inputTokens={totals.inputTokens}
          outputTokens={totals.outputTokens}
          contextPct={telemetry.contextPct}
          subagentRuns={totals.subagentRuns}
          guardrailBlocks={totals.guardrailBlocks}
          bottleneckSpan={telemetry.bottleneckSpan}
          onInspectSpan={handleInspectPayload}
          effectiveScope={effectiveScope}
          onScopeChange={setTurnScope}
          spanFilter={spanFilter}
          onSpanFilterChange={setSpanFilter}
          inspectorSelection={inspectorSelection}
          onToggleInspectorMode={toggleInspectorMode}
          issueCount={issues.length}
        />
      }
      content={
        <LayoutContent padding={3} isScrollable label="Execution waterfall">
          <VStack gap={3} width="100%">
            <TrailWaterfallView
              turns={waterfallTurns}
              inspectorSelection={inspectorSelection}
              onInspectPayload={handleInspectPayload}
            />
          </VStack>
        </LayoutContent>
      }
      end={
        inspectorSelection ? (
          <TrailInspectorPanel
            selection={inspectorSelection}
            turns={summary.turns}
            issues={issues}
            workspacePath={workspacePath}
            activeProjectId={activeProjectId}
            mode={mode}
            pinnedSkills={pinnedSkills}
            installedSkills={installedSkills}
            fetchProjectMemory={fetchProjectMemory}
            onClose={() => setInspectorSelection(null)}
            onSelectPayload={handleInspectPayload}
            onJumpToDiff={handleJumpToDiff}
          />
        ) : undefined
      }
      footer={
        !footerContent ? undefined : (
          <LayoutFooter padding={0} hasDivider>
            <Section variant="transparent" paddingInline={3} paddingBlock={2}>
              {footerContent}
            </Section>
          </LayoutFooter>
        )
      }
    />
  );
}
