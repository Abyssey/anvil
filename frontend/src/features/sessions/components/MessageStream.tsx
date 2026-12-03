import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Badge, Banner, Button, Card, ChatLayout, ChatMessage, ChatMessageBubble, ChatMessageList,
  Collapsible, HStack, Icon, Markdown, Spinner, Text, VStack,
} from "@astryxdesign/core";
import { Heading } from "@astryxdesign/core/Heading";
import { ArrowUturnLeftIcon } from "@heroicons/react/24/outline";
import { APP_NAME } from "@/shared/constants";
import { MARKDOWN_PLUGINS } from "@/shared/markdown";
import { ConfirmAlert, PlanReviewBanner } from "@/shared/ui";
import { formatCompactTokenCount } from "../contextUsage";
import { formatRevertDescription, summarizeRevertImpact } from "../revertSummary";
import { useSessionsStore } from "../store";
import { computeAssistantTurnDurationMs, formatWorkedDuration, formatWorkingDuration, groupToolCalls } from "../toolCallGroups";
import type { QuestionAnswer, ResumeDecision, RunMode } from "../types";
import { AssistantTurnMessage } from "./AssistantTurnMessage";
import { Composer } from "./Composer";
import { ShellApprovalCard } from "./ShellApprovalCard";

const ONBOARDING_PROMPT = "이 프로젝트 구조와 핵심 의존성을 파악해서 온보딩 문서로 정리해줘";

export interface MessageStreamProps {
  workspacePath: string;
  isLlmConfigured: boolean;
  isArtifactsDrawerOpen: boolean;
  pinnedSkills: readonly string[];
  availableSkills?: readonly { name: string; description: string }[];
  contextWindowLimit?: number;
  onUnpinSkill: (name: string) => void;
  onSetMode: (mode: RunMode) => Promise<void>;
  onSendMessage: (content: string, explicitPinnedSkills?: string[]) => Promise<void>;
  onCompactSession?: (focus?: string) => Promise<void>;
  onEnqueueMessage: (content: string) => Promise<void>;
  onSteerMessage: (content: string) => Promise<void>;
  onSteerQueuedMessage: (queueId: string) => Promise<void>;
  onSendQueuedMessageNow: (queueId: string) => Promise<void>;
  onEditQueuedMessage: (queueId: string) => void;
  onRemoveQueuedMessage: (queueId: string) => void;
  onStopStream: () => void;
  onResumeInterrupt: (decision: ResumeDecision, feedback?: string, answers?: QuestionAnswer[]) => Promise<void>;
  onLoadOlderMessages: () => Promise<void>;
  onRevertFromMessage: (messageId: string) => Promise<void>;
  onOpenSettings: () => void;
  onOpenPlanArtifact: () => void;
}

export function MessageStream({
  workspacePath, isLlmConfigured, isArtifactsDrawerOpen, pinnedSkills, availableSkills,
  contextWindowLimit, onUnpinSkill, onSetMode, onSendMessage, onCompactSession, onEnqueueMessage,
  onSteerMessage, onSteerQueuedMessage, onSendQueuedMessageNow, onEditQueuedMessage,
  onRemoveQueuedMessage, onStopStream, onResumeInterrupt, onLoadOlderMessages,
  onRevertFromMessage, onOpenSettings, onOpenPlanArtifact,
}: MessageStreamProps) {
  const activeSession = useSessionsStore((s) => s.activeSession);
  const messages = useSessionsStore((s) => s.messages);
  const turnDurationsMs = useSessionsStore((s) => s.turnDurationsMs);
  const hasMoreMessages = useSessionsStore((s) => s.hasMoreMessages);
  const isLoadingOlderMessages = useSessionsStore((s) => s.isLoadingOlderMessages);
  const streamingAssistant = useSessionsStore((s) => s.streamingAssistant);
  const isStreaming = useSessionsStore((s) => s.isStreaming);

  const chatScrollRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<{ prevHeight: number; prevTop: number; prevFirstId: string; sawLoading: boolean } | null>(null);
  const [isTopArmed, setIsTopArmed] = useState(false);
  const [openOverrides, setOpenOverrides] = useState<Record<string, boolean>>({});
  const [liveNowMs, setLiveNowMs] = useState(() => Date.now());
  const [revertTargetId, setRevertTargetId] = useState<string | null>(null);
  const [isRevertingTurn, setIsRevertingTurn] = useState(false);

  const sessionKey = activeSession?.id ?? "empty";
  const startedAtMs = streamingAssistant?.startedAtMs ?? null;
  const firstMsgId = messages[0]?.id ?? "";
  const lastMsgId = messages[messages.length - 1]?.id ?? "";
  const toolSig = streamingAssistant?.toolCalls.map((tc) => `${tc.id}:${tc.status}:${tc.output.length}`).join(",") ?? "";
  const pending = activeSession?.pending_interrupt;
  const showInlinePlan = pending?.kind === "plan_review" && !isArtifactsDrawerOpen;
  const hasContent = messages.length > 0 || streamingAssistant !== null || Boolean(pending);

  const guardsRef = useRef({ armed: false, hasMore: false, loading: false, firstId: "", persisted: false });
  guardsRef.current = {
    armed: isTopArmed,
    hasMore: hasMoreMessages,
    loading: isLoadingOlderMessages,
    firstId: firstMsgId,
    persisted: messages.some((m) => !m.id.startsWith("local-")),
  };
  const pinnedBottomRef = useRef(true);
  const prevLastIdRef = useRef(lastMsgId);
  const toggleGroup = useCallback((id: string, next: boolean) => setOpenOverrides((p) => ({ ...p, [id]: next })), []);

  useEffect(() => { setOpenOverrides({}); setRevertTargetId(null); setIsRevertingTurn(false); }, [sessionKey]);

  const revertImpact = useMemo(() => summarizeRevertImpact(messages, revertTargetId), [messages, revertTargetId]);
  const handleConfirmRevert = useCallback(async () => {
    if (!revertTargetId || isRevertingTurn) return;
    setIsRevertingTurn(true);
    try { await onRevertFromMessage(revertTargetId); setRevertTargetId(null); }
    catch { /* Surfaced via streamError */ }
    finally { setIsRevertingTurn(false); }
  }, [onRevertFromMessage, isRevertingTurn, revertTargetId]);

  useEffect(() => {
    if (!isStreaming || startedAtMs === null) return;
    setLiveNowMs(Date.now());
    const id = window.setInterval(() => setLiveNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isStreaming, startedAtMs]);

  const triggerLoadOlder = useCallback(async () => {
    const g = guardsRef.current;
    if (!g.armed || !g.hasMore || g.loading || !g.persisted) return;
    const el = chatScrollRef.current;
    if (el) restoreRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop, prevFirstId: g.firstId, sawLoading: false };
    void onLoadOlderMessages();
  }, [onLoadOlderMessages]);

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
      if (messages[messages.length - 1]?.role === "user") pinnedBottomRef.current = true;
    }
    if (restoreRef.current || !pinnedBottomRef.current) return;
    return syncBottom();
  }, [sessionKey, lastMsgId, messages, streamingAssistant?.content.length ?? 0, streamingAssistant?.thinking.length ?? 0, toolSig, pending?.kind ?? ""]);

  useLayoutEffect(() => {
    const r = restoreRef.current;
    if (!r) return;
    if (firstMsgId !== r.prevFirstId) {
      restoreRef.current = null;
      const el = chatScrollRef.current;
      if (el) el.scrollTop = r.prevTop + Math.max(0, el.scrollHeight - r.prevHeight);
    } else if (isLoadingOlderMessages) r.sawLoading = true;
    else if (r.sawLoading) restoreRef.current = null;
  }, [firstMsgId, messages.length, isLoadingOlderMessages]);

  const streamingBlocks = streamingAssistant
    ? groupToolCalls(streamingAssistant.toolCalls, {
        isStreaming,
        hasAssistantTextStarted: streamingAssistant.hasTrailingAssistantText ?? streamingAssistant.content.trim().length > 0,
        groupKeyPrefix: `${sessionKey}:stream`,
        textSplitIndices: streamingAssistant.textSplitAfterIndices,
      })
    : [];
  const liveLabel = isStreaming && startedAtMs !== null ? formatWorkingDuration(Math.max(0, liveNowMs - startedAtMs)) : null;

  return (
    <>
      <ChatLayout
        key={sessionKey} ref={chatScrollRef} density="balanced" scrollButton={null}
        composer={
          <Composer
            pinnedSkills={pinnedSkills} availableSkills={availableSkills}
            contextWindowLimit={contextWindowLimit} onUnpinSkill={onUnpinSkill} onSetMode={onSetMode}
            onSendMessage={onSendMessage} onCompactSession={onCompactSession}
            onEnqueueMessage={onEnqueueMessage} onSteerMessage={onSteerMessage}
            onSteerQueuedMessage={onSteerQueuedMessage} onSendQueuedMessageNow={onSendQueuedMessageNow}
            onEditQueuedMessage={onEditQueuedMessage} onRemoveQueuedMessage={onRemoveQueuedMessage}
            onStopStream={onStopStream} onResumeInterrupt={onResumeInterrupt}
          />
        }
        emptyState={!hasContent ? (
          <VStack gap={4} hAlign="center" padding={6}>
            <Heading level={2}>{`${APP_NAME} Coding Agent`}</Heading>
            <Text color="secondary">
              Inspect any repository in seconds with Ask mode, or switch to Plan to review edits before execution.
            </Text>
            {!isLlmConfigured && (
              <Banner
                status="info" collapsible={false} title="Configure your LLM endpoint"
                description="Set Endpoint URL, Model ID (e.g. qwen3.8-flash), and API Key in Settings."
                endContent={<Button label="Open Settings" variant="primary" size="sm" onClick={onOpenSettings} />}
              />
            )}
            <Button label={ONBOARDING_PROMPT} variant="secondary" onClick={() => void onSendMessage(ONBOARDING_PROMPT)} />
          </VStack>
        ) : undefined}
      >
        {hasContent ? (
          <ChatMessageList isStreaming={isStreaming} scrollToTopAction={hasMoreMessages && isTopArmed ? triggerLoadOlder : undefined}>
            {isLoadingOlderMessages && (
              <HStack gap={2} hAlign="center" vAlign="center" padding={2} role="status">
                <Spinner size="sm" shade="subtle" aria-hidden="true" />
                <Text type="supporting" color="secondary">Loading older messages...</Text>
              </HStack>
            )}
            {messages.map((msg, idx) => {
              if (msg.compaction) {
                const c = msg.compaction;
                return (
                  <Card key={msg.id} variant="muted" padding={3} width="100%">
                    <Collapsible
                      defaultIsOpen={false}
                      trigger={
                        <HStack hAlign="between" vAlign="center" gap={2} width="100%" wrap="wrap">
                          <HStack gap={2} vAlign="center">
                            <Badge label="Compacted" variant="info" />
                            <Text type="label" weight="semibold">Context Compacted</Text>
                          </HStack>
                          <Text type="supporting" color="secondary" hasTabularNumbers>
                            {`${formatCompactTokenCount(c.before_tokens)} → ${formatCompactTokenCount(c.after_tokens)} tokens · ${c.compacted_messages} messages${c.focus ? ` · focus: ${c.focus}` : ""}`}
                          </Text>
                        </HStack>
                      }
                    >
                      <VStack paddingBlockStart={2} width="100%">
                        <Markdown contentWidth="100%" density="compact" plugins={MARKDOWN_PLUGINS}>{msg.content}</Markdown>
                      </VStack>
                    </Collapsible>
                  </Card>
                );
              }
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
              const durationMs = computeAssistantTurnDurationMs(messages, idx, turnDurationsMs);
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
                          isDisabled={isStreaming || isRevertingTurn} onClick={() => setRevertTargetId(msg.id)}
                        />
                      )}
                    </HStack>
                  ) : undefined}
                  thinking={msg.thinking} content={msg.content} blocks={blocks}
                  isStreaming={false} openOverrides={openOverrides} onToggleGroup={toggleGroup}
                />
              );
            })}
            {streamingAssistant && (
              <AssistantTurnMessage
                metadata={liveLabel ? <Text type="supporting" color="secondary" hasTabularNumbers>{liveLabel}</Text> : undefined}
                thinking={streamingAssistant.thinking} content={streamingAssistant.content}
                blocks={streamingBlocks} isStreaming openOverrides={openOverrides} onToggleGroup={toggleGroup}
              />
            )}
            {showInlinePlan && pending && (
              <PlanReviewBanner
                description={pending.summary ?? "Open the implementation plan to review or proceed."}
                isBusy={isStreaming} onCancel={() => void onResumeInterrupt("deny")} onApprove={() => void onResumeInterrupt("approve")}
                startAction={<Button label="Open Plan" variant="secondary" size="sm" onClick={onOpenPlanArtifact} />}
              />
            )}
            <ShellApprovalCard workspacePath={workspacePath} onResumeInterrupt={(d) => onResumeInterrupt(d)} />
          </ChatMessageList>
        ) : null}
      </ChatLayout>
      <ConfirmAlert
        isOpen={revertTargetId !== null} isBusy={isRevertingTurn} title="Revert to before this turn?"
        description={formatRevertDescription(revertImpact.affectedFiles, revertImpact.laterTurnCount)}
        actionLabel="Revert Turn" onCancel={() => setRevertTargetId(null)} onConfirm={() => void handleConfirmRevert()}
      />
    </>
  );
}
