import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Banner, Button, ChatLayout, ChatMessageList, HStack, Spinner, Text, VStack,
} from "@astryxdesign/core";
import { Heading } from "@astryxdesign/core/Heading";
import { APP_NAME } from "@/shared/constants";
import { ConfirmAlert } from "@/shared/ui";
import { formatRevertDescription, summarizeRevertImpact } from "../revertSummary";
import { useSessionsStore } from "../store";
import type { SessionNotice } from "../types";
import type { ComposerProps } from "./Composer";
import { PersistedMessageList } from "./PersistedMessageList";
import { SessionApprovalBanners, SessionComposerDock } from "./SessionInteractionFooter";
import { StreamingTurnTail } from "./StreamingTurnTail";

const ONBOARDING_PROMPT =
  "Analyze this project structure and key dependencies and write a concise onboarding overview.";
const ONBOARDING_LABEL = "Analyze project structure & dependencies";

export interface MessageStreamProps {
  workspacePath: string;
  isLlmConfigured: boolean;
  isArtifactsDrawerOpen: boolean;
  composerProps: ComposerProps;
  onLoadOlderMessages: () => Promise<void>;
  onRevertFromMessage: (messageId: string) => Promise<void>;
  onOpenSettings: () => void;
  onOpenPlanArtifact: () => void;
  onInspectTrail?: () => void;
  onForkFromMessage?: (messageId: string) => Promise<void>;
  onSendReviewToSource?: (sourceSessionId: string, reviewContent: string) => Promise<void>;
  onOpenMentionedFile?: (relPath: string) => void;
  onStopBtw?: (sessionId: string) => void;
  onDismissBtw?: (sessionId: string) => void;
  sessionNotice?: SessionNotice | null;
  onDismissNotice?: () => void;
}

export function MessageStream({
  workspacePath, isLlmConfigured, isArtifactsDrawerOpen, composerProps, onLoadOlderMessages,
  onRevertFromMessage, onOpenSettings, onOpenPlanArtifact, onInspectTrail,
  onForkFromMessage, onSendReviewToSource, onOpenMentionedFile, onStopBtw, onDismissBtw,
  sessionNotice = null, onDismissNotice,
}: MessageStreamProps) {
  const activeSession = useSessionsStore((s) => s.activeSession);
  const messages = useSessionsStore((s) => s.messages);
  const turnDurationsMs = useSessionsStore((s) => s.turnDurationsMs);
  const hasMoreMessages = useSessionsStore((s) => s.hasMoreMessages);
  const isLoadingOlderMessages = useSessionsStore((s) => s.isLoadingOlderMessages);
  const hasStreamingDraft = useSessionsStore((s) => s.streamingAssistant !== null);
  const isStreaming = useSessionsStore((s) => s.isStreaming);

  const chatScrollRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);
  const restoreRef = useRef<{ prevHeight: number; prevTop: number; prevFirstId: string; sawLoading: boolean } | null>(null);
  const [isTopArmed, setIsTopArmed] = useState(false);
  const [openOverrides, setOpenOverrides] = useState<Record<string, boolean>>({});
  const [revertTargetId, setRevertTargetId] = useState<string | null>(null);
  const [isRevertingTurn, setIsRevertingTurn] = useState(false);

  const sessionKey = activeSession?.id ?? "empty";
  const firstMsgId = messages[0]?.id ?? "";
  const lastMsgId = messages[messages.length - 1]?.id ?? "";
  const pending = activeSession?.pending_interrupt;
  const hasContent = messages.length > 0 || hasStreamingDraft || Boolean(pending);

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

  useEffect(() => {
    setOpenOverrides({});
    setRevertTargetId(null);
    setIsRevertingTurn(false);
  }, [sessionKey]);

  useEffect(() => {
    if (isStreaming || hasStreamingDraft) return;
    const streamPrefix = `${sessionKey}:stream:`;
    setOpenOverrides((prev) => {
      const keys = Object.keys(prev);
      if (!keys.some((k) => k.startsWith(streamPrefix))) return prev;
      const next: Record<string, boolean> = {};
      for (const k of keys) {
        if (!k.startsWith(streamPrefix)) next[k] = prev[k];
      }
      return next;
    });
  }, [isStreaming, hasStreamingDraft, sessionKey]);

  const revertImpact = useMemo(() => summarizeRevertImpact(messages, revertTargetId), [messages, revertTargetId]);
  const handleConfirmRevert = useCallback(async () => {
    if (!revertTargetId || isRevertingTurn) return;
    setIsRevertingTurn(true);
    try { await onRevertFromMessage(revertTargetId); setRevertTargetId(null); }
    catch { /* Surfaced via streamError */ }
    finally { setIsRevertingTurn(false); }
  }, [onRevertFromMessage, isRevertingTurn, revertTargetId]);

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

  const scheduleScrollBottom = useCallback((onSettled?: () => void) => {
    if (restoreRef.current || !pinnedBottomRef.current) {
      onSettled?.();
      return;
    }
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      if (!restoreRef.current && pinnedBottomRef.current && chatScrollRef.current) {
        chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
      }
      onSettled?.();
    });
  }, []);

  useEffect(() => () => {
    if (scrollRafRef.current !== null) {
      window.cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    setIsTopArmed(false);
    restoreRef.current = null;
    pinnedBottomRef.current = true;
    scheduleScrollBottom(() => setIsTopArmed(true));
  }, [sessionKey, scheduleScrollBottom]);

  useEffect(() => {
    if (lastMsgId !== prevLastIdRef.current) {
      prevLastIdRef.current = lastMsgId;
      if (messages[messages.length - 1]?.role === "user") pinnedBottomRef.current = true;
    }
    scheduleScrollBottom();
  }, [sessionKey, lastMsgId, messages.length, pending?.kind, scheduleScrollBottom]);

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

  const handleStreamingGrowth = useCallback(() => {
    scheduleScrollBottom();
  }, [scheduleScrollBottom]);

  return (
    <>
      <ChatLayout
        key={sessionKey} ref={chatScrollRef} density="balanced" scrollButton={null}
        composer={
          <SessionComposerDock
            composerProps={composerProps}
            sessionNotice={sessionNotice}
            onDismissNotice={onDismissNotice}
            onStopBtw={onStopBtw}
            onDismissBtw={onDismissBtw}
          />
        }
        emptyState={!hasContent ? (
          <VStack gap={4} hAlign="center" padding={4} width="100%" maxWidth={560}>
            <Heading level={2}>{`${APP_NAME} Coding Agent`}</Heading>
            <Text color="secondary">
              Read-only exploration and Q&A run immediately; file edits prompt for approval first.
            </Text>
            {!isLlmConfigured && (
              <Banner
                status="info" collapsible={false} title="Configure your LLM endpoint"
                description="Set Endpoint URL, Model ID, and API Key in Settings."
                endContent={<Button label="Open Settings" variant="primary" size="sm" onClick={onOpenSettings} />}
              />
            )}
            <Button
              label={ONBOARDING_LABEL}
              tooltip={ONBOARDING_PROMPT}
              variant="secondary"
              onClick={() => void composerProps.onSendMessage(ONBOARDING_PROMPT)}
            />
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
            <PersistedMessageList
              messages={messages}
              turnDurationsMs={turnDurationsMs}
              isStreaming={isStreaming}
              isRevertingTurn={isRevertingTurn}
              openOverrides={openOverrides}
              onToggleGroup={toggleGroup}
              onInspectTrail={onInspectTrail}
              onForkFromMessage={onForkFromMessage}
              onRequestRevert={setRevertTargetId}
              onSendReviewToSource={onSendReviewToSource}
              onOpenMentionedFile={onOpenMentionedFile}
            />
            <StreamingTurnTail
              sessionKey={sessionKey}
              openOverrides={openOverrides}
              onToggleGroup={toggleGroup}
              onContentGrowth={handleStreamingGrowth}
            />
            <SessionApprovalBanners
              pendingInterrupt={pending}
              isArtifactsDrawerOpen={isArtifactsDrawerOpen}
              isStreaming={isStreaming}
              workspacePath={workspacePath}
              onResumeInterrupt={(d) => composerProps.onResumeInterrupt(d)}
              onOpenPlanArtifact={onOpenPlanArtifact}
            />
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
