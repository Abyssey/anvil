import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Avatar, Badge, Banner, Button, ChatLayout, ChatMessage, ChatMessageBubble,
  ChatMessageList, ChatToolCalls, Collapsible, HStack, Icon, Markdown, Spinner, Text, VStack,
} from "@astryxdesign/core";
import { Heading } from "@astryxdesign/core/Heading";
import { ArrowUturnLeftIcon } from "@heroicons/react/24/outline";
import type { ChatMessage as ChatMessageEntity } from "../../api/types";
import { APP_NAME } from "../../constants";
import { useWorkspace } from "../../state/workspaceContext";
import {
  computeAssistantTurnDurationMs, formatWorkedDuration,
  formatWorkingDuration, groupToolCalls, type GroupedToolBlock,
} from "../../utils/toolCallGroups";
import { MARKDOWN_PLUGINS, STREAMING_MARKDOWN_PLUGINS } from "../markdown/markdownPlugins";
import { ConfirmAlert } from "../workspace/AppErrorBoundary";
import { Composer } from "./Composer";
import { ExplorationGroupView, toChatToolCallItem } from "./ExplorationGroupView";
import { PlanReviewBanner, ShellApprovalCard } from "./ShellApprovalCard";
import { SubagentGroupView } from "./SubagentCardView";
const ONBOARDING_PROMPT = "이 프로젝트 구조와 핵심 의존성을 파악해서 온보딩 문서로 정리해줘";
const isSynthesizedQa = (c: string) =>
  c.startsWith("Q. ") || c.startsWith("1. Q. ") || c.startsWith("질문 건너뜀");

function summarizeRevertImpact(messages: readonly ChatMessageEntity[], targetId: string | null) {
  const targetIdx = targetId ? messages.findIndex((m) => m.id === targetId) : -1;
  if (targetIdx < 0) return { affectedFiles: [] as string[], laterTurnCount: 0 };
  let start = targetIdx;
  if (messages[start].role === "assistant") {
    while (start > 0) {
      const prev = messages[start - 1];
      start -= 1;
      if (prev.role === "assistant" || (isSynthesizedQa(prev.content) && start >= 1)) continue;
      break;
    }
  }
  const affectedFiles = [...new Set(messages.slice(start).flatMap((m) => m.changed_files ?? []))];
  const laterTurnCount = messages.slice(targetIdx + 1).filter((m) => m.role === "assistant").length;
  return { affectedFiles, laterTurnCount };
}

function formatRevertDescription(files: string[], laterTurns: number): string {
  const later = laterTurns > 0 ? ` and ${laterTurns} later ${laterTurns === 1 ? "turn" : "turns"}` : "";
  const tail = `removes this turn${later} from the session, and places your prompt back in the composer.`;
  if (files.length === 0) {
    return `Removes this turn${later} from the session and places your prompt back in the composer.`;
  }
  const more = files.length > 3 ? ` (+${files.length - 3} more)` : "";
  return `Restores ${files.length} workspace ${files.length === 1 ? "file" : "files"} (${files.slice(0, 3).join(", ")}${more}) to before this turn, ${tail}`;
}

function AssistantTurnMessage(p: {
  metadata?: ReactNode; thinking: string; content: string; blocks: readonly GroupedToolBlock[];
  isStreaming: boolean; openOverrides: Readonly<Record<string, boolean>>; onToggleGroup: (id: string, next: boolean) => void;
}) {
  const plugins = p.isStreaming ? STREAMING_MARKDOWN_PLUGINS : MARKDOWN_PLUGINS;
  return (
    <ChatMessage sender="assistant" avatar={<Avatar name={APP_NAME} size="sm" />} metadata={p.metadata}>
      {p.thinking && (
        <VStack width="100%">
          <Collapsible defaultIsOpen={p.isStreaming} trigger={<Text type="label" color="secondary">Thinking</Text>}>
            <ChatMessageBubble variant="ghost" width="100%">
              <Markdown contentWidth="100%" density="compact" isStreaming={p.isStreaming} plugins={plugins}>{p.thinking}</Markdown>
            </ChatMessageBubble>
          </Collapsible>
        </VStack>
      )}
      {p.blocks.length > 0 && (
        <VStack gap={1} width="100%">
          {p.blocks.map((b, idx) =>
            b.kind === "exploration_group" ? (
              <ExplorationGroupView key={b.id} group={b} isOpen={p.openOverrides[b.id] ?? false} onToggle={p.onToggleGroup} />
            ) : b.kind === "subagent_group" ? (
              <SubagentGroupView key={b.id} group={b} openOverrides={p.openOverrides} onToggle={p.onToggleGroup} />
            ) : (
              <ChatToolCalls key={b.id} calls={[toChatToolCallItem(b.call, idx)]} />
            ),
          )}
        </VStack>
      )}
      {p.content && (
        <ChatMessageBubble variant="ghost" width="100%">
          <Markdown contentWidth="100%" density="compact" isStreaming={p.isStreaming} plugins={plugins}>{p.content}</Markdown>
        </ChatMessageBubble>
      )}
    </ChatMessage>
  );
}

export function MessageStream() {
  const { state, actions, meta } = useWorkspace();
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<{ prevHeight: number; prevTop: number; prevFirstId: string; sawLoading: boolean } | null>(null);
  const [isTopArmed, setIsTopArmed] = useState(false);
  const [openOverrides, setOpenOverrides] = useState<Record<string, boolean>>({});
  const [liveNowMs, setLiveNowMs] = useState(() => Date.now());
  const [revertTargetId, setRevertTargetId] = useState<string | null>(null);
  const [isRevertingTurn, setIsRevertingTurn] = useState(false);
  const sessionKey = state.activeSession?.id ?? "empty";
  const startedAtMs = state.streamingAssistant?.startedAtMs ?? null;
  const firstMsgId = state.messages[0]?.id ?? "";
  const lastMsgId = state.messages[state.messages.length - 1]?.id ?? "";
  const toolSig =
    state.streamingAssistant?.toolCalls.map((tc) => `${tc.id}:${tc.status}:${tc.output.length}`).join(",") ?? "";
  const pending = state.activeSession?.pending_interrupt;
  const showInlinePlan = pending?.kind === "plan_review" && state.rightDrawerTab !== "artifacts";
  const hasContent = state.messages.length > 0 || state.streamingAssistant !== null || Boolean(pending);
  const guardsRef = useRef({ armed: false, hasMore: false, loading: false, firstId: "", persisted: false });
  guardsRef.current = {
    armed: isTopArmed, hasMore: state.hasMoreMessages, loading: state.isLoadingOlderMessages,
    firstId: firstMsgId, persisted: state.messages.some((m) => !m.id.startsWith("local-")),
  };
  const pinnedBottomRef = useRef(true);
  const prevLastIdRef = useRef(lastMsgId);
  const { loadOlderMessages } = actions;
  const toggleGroup = useCallback((id: string, next: boolean) => setOpenOverrides((p) => ({ ...p, [id]: next })), []);
  useEffect(() => { setOpenOverrides({}); setRevertTargetId(null); setIsRevertingTurn(false); }, [sessionKey]);
  const revertImpact = useMemo(() => summarizeRevertImpact(state.messages, revertTargetId), [state.messages, revertTargetId]);
  const handleConfirmRevert = useCallback(async () => {
    if (!revertTargetId || isRevertingTurn) return;
    setIsRevertingTurn(true);
    try { await actions.revertFromMessage(revertTargetId); setRevertTargetId(null); }
    catch { /* Surfaced via state.streamError */ }
    finally { setIsRevertingTurn(false); }
  }, [actions, isRevertingTurn, revertTargetId]);
  useEffect(() => {
    if (!state.isStreaming || startedAtMs === null) return;
    setLiveNowMs(Date.now());
    const id = window.setInterval(() => setLiveNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [state.isStreaming, startedAtMs]);
  const triggerLoadOlder = useCallback(async () => {
    const g = guardsRef.current;
    if (!g.armed || !g.hasMore || g.loading || !g.persisted) return;
    const el = chatScrollRef.current;
    if (el) restoreRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop, prevFirstId: g.firstId, sawLoading: false };
    void loadOlderMessages();
  }, [loadOlderMessages]);
  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    const onScroll = () => {
      pinnedBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 72;
      if (el.scrollTop <= 48) void triggerLoadOlder();
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [sessionKey, hasContent, triggerLoadOlder]);
  const syncBottom = (onSettled?: () => void) => {
    if (chatScrollRef.current) chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    const rafId = window.requestAnimationFrame(() => {
      if (!restoreRef.current && pinnedBottomRef.current && chatScrollRef.current) {
        chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
      }
      onSettled?.();
    });
    return () => window.cancelAnimationFrame(rafId);
  };
  useLayoutEffect(() => {
    setIsTopArmed(false);
    restoreRef.current = null;
    pinnedBottomRef.current = true;
    return syncBottom(() => setIsTopArmed(true));
  }, [sessionKey]);
  useLayoutEffect(() => {
    if (lastMsgId !== prevLastIdRef.current) {
      prevLastIdRef.current = lastMsgId;
      if (state.messages[state.messages.length - 1]?.role === "user") pinnedBottomRef.current = true;
    }
    if (restoreRef.current || !pinnedBottomRef.current) return;
    return syncBottom();
  }, [
    sessionKey, lastMsgId, state.messages, state.streamingAssistant?.content.length ?? 0,
    state.streamingAssistant?.thinking.length ?? 0, toolSig, pending?.kind ?? "",
  ]);
  useLayoutEffect(() => {
    const r = restoreRef.current;
    if (!r) return;
    if (firstMsgId !== r.prevFirstId) {
      restoreRef.current = null;
      const el = chatScrollRef.current;
      if (el) el.scrollTop = r.prevTop + Math.max(0, el.scrollHeight - r.prevHeight);
    } else if (state.isLoadingOlderMessages) r.sawLoading = true;
    else if (r.sawLoading) restoreRef.current = null;
  }, [firstMsgId, state.messages.length, state.isLoadingOlderMessages]);
  const streamingBlocks = state.streamingAssistant
    ? groupToolCalls(state.streamingAssistant.toolCalls, {
        isStreaming: state.isStreaming,
        hasAssistantTextStarted:
          state.streamingAssistant.hasTrailingAssistantText ?? state.streamingAssistant.content.trim().length > 0,
        groupKeyPrefix: `${sessionKey}:stream`,
        textSplitIndices: state.streamingAssistant.textSplitAfterIndices,
      })
    : [];
  const liveLabel = state.isStreaming && startedAtMs !== null
    ? formatWorkingDuration(Math.max(0, liveNowMs - startedAtMs))
    : null;
  return (
    <>
      <ChatLayout
        key={sessionKey}
        ref={chatScrollRef}
        density="balanced"
        scrollButton={null}
        composer={<Composer />}
        emptyState={!hasContent ? (
          <VStack gap={4} hAlign="center" padding={6}>
            <Heading level={2}>{`${APP_NAME} Coding Agent`}</Heading>
            <Text color="secondary">
              Inspect any repository in seconds with Ask mode, or switch to Plan to review edits before execution.
            </Text>
            {!meta.configured && (
              <Banner
                status="info" collapsible={false} title="Configure your LLM endpoint"
                description="Set Endpoint URL, Model ID (e.g. qwen3.8-flash), and API Key in Settings."
                endContent={<Button label="Open Settings" variant="primary" size="sm" onClick={actions.openSettings} />}
              />
            )}
            <Button label={ONBOARDING_PROMPT} variant="secondary" onClick={() => void actions.sendMessage(ONBOARDING_PROMPT)} />
          </VStack>
        ) : undefined}
      >
        {hasContent ? (
          <ChatMessageList isStreaming={state.isStreaming}
            scrollToTopAction={state.hasMoreMessages && isTopArmed ? triggerLoadOlder : undefined}>
            {state.isLoadingOlderMessages && (
              <HStack gap={2} hAlign="center" vAlign="center" padding={2} role="status">
                <Spinner size="sm" shade="subtle" aria-hidden="true" />
                <Text type="supporting" color="secondary">Loading older messages...</Text>
              </HStack>
            )}
            {state.messages.map((msg, idx) => {
              if (msg.role === "user") {
                return (
                  <ChatMessage key={msg.id} sender="user">
                    <ChatMessageBubble><Markdown contentWidth="100%" density="compact" plugins={MARKDOWN_PLUGINS}>{msg.content}</Markdown></ChatMessageBubble>
                  </ChatMessage>
                );
              }
              const blocks = Array.isArray(msg.tool_calls)
                ? groupToolCalls(msg.tool_calls, { isStreaming: false, hasAssistantTextStarted: msg.content.trim().length > 0, groupKeyPrefix: msg.id })
                : [];
              const durationMs = computeAssistantTurnDurationMs(state.messages, idx, state.turnDurationsMs);
              const changedCount = msg.changed_files?.length ?? 0;
              const canRevert = !msg.id.startsWith("local-");
              const stampBadge =
                msg.verification_stamp === "passed" ? <Badge label="Verified" variant="green" />
                : msg.verification_stamp === "failed" ? <Badge label="Checks failed" variant="orange" />
                : null;
              return (
                <AssistantTurnMessage
                  key={msg.id}
                  metadata={durationMs !== null || stampBadge !== null || canRevert ? (
                    <HStack gap={2} vAlign="center" wrap="wrap">
                      {durationMs !== null && <Text type="supporting" color="secondary" hasTabularNumbers>{formatWorkedDuration(durationMs)}</Text>}
                      {stampBadge}
                      {canRevert && (
                        <Button
                          size="sm" variant="ghost" icon={<Icon icon={ArrowUturnLeftIcon} size="sm" />}
                          label={changedCount > 0 ? `Revert (${changedCount})` : "Revert"}
                          isDisabled={state.isStreaming || isRevertingTurn}
                          onClick={() => setRevertTargetId(msg.id)} />
                      )}
                    </HStack>
                  ) : undefined}
                  thinking={msg.thinking}
                  content={msg.content}
                  blocks={blocks}
                  isStreaming={false}
                  openOverrides={openOverrides}
                  onToggleGroup={toggleGroup}
                />
              );
            })}
            {state.streamingAssistant && (
              <AssistantTurnMessage
                metadata={liveLabel ? <Text type="supporting" color="secondary" hasTabularNumbers>{liveLabel}</Text> : undefined}
                thinking={state.streamingAssistant.thinking} content={state.streamingAssistant.content}
                blocks={streamingBlocks} isStreaming openOverrides={openOverrides} onToggleGroup={toggleGroup} />
            )}
            {showInlinePlan && (
              <PlanReviewBanner
                description={pending.summary ?? "Open the implementation plan to review or proceed."}
                startAction={
                  <Button label="Open Plan" variant="secondary" size="sm"
                    onClick={() => { actions.setActiveArtifactTab("implementation_plan"); actions.openRightDrawer("artifacts"); }}
                  />
                }
              />
            )}
            <ShellApprovalCard />
          </ChatMessageList>
        ) : null}
      </ChatLayout>
      <ConfirmAlert isOpen={revertTargetId !== null} isBusy={isRevertingTurn} title="Revert to before this turn?"
        description={formatRevertDescription(revertImpact.affectedFiles, revertImpact.laterTurnCount)}
        actionLabel="Revert Turn" onCancel={() => setRevertTargetId(null)}
        onConfirm={() => void handleConfirmRevert()} />
    </>
  );
}
