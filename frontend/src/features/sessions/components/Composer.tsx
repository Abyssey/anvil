import { useEffect, useRef, useState } from "react";
import { Banner, Button, ChatComposer, ChatSendButton, useHotkeys, VStack } from "@astryxdesign/core";
import { extractMentionedPaths, toggleMentionTriggerDraft } from "../mentionParser";
import {
  COMPOSER_PLACEHOLDER_BY_MODE,
  parseSlashCommandInvocation,
  PLAN_COMPOSER_PLACEHOLDER,
  toggleSlashTriggerDraft,
} from "../slashCommands";
import { useSessionsStore } from "../store";
import type {
  MentionCandidate,
  MessageAttachment,
  QuestionAnswer,
  QueuedPrompt,
  ResumeDecision,
  RunMode,
  SendMessageExtras,
  WorkspaceKind,
} from "../types";
import { ComposerDrawerAttachments } from "./ComposerAttachmentTray";

export type { SendMessageExtras };
import { ComposerFooterBar, ComposerSendActions } from "./ComposerFooterBar";
import { MentionMenu } from "./MentionMenu";
import { QueuedMessagesDrawer } from "./QueuedMessagesDrawer";
import { SlashCommandMenu } from "./SlashCommandMenu";
import { useComposerAttachments } from "./useComposerAttachments";
import { useComposerMenus } from "./useComposerMenus";
import { UserQuestionCard } from "./UserQuestionCard";

const EMPTY_QUEUED: QueuedPrompt[] = [];
const EMPTY_SKILLS: readonly { name: string; description: string }[] = [];
const NARROW_COMPOSER_THRESHOLD_PX = 460;

export interface ComposerProps {
  availableSkills?: readonly { name: string; description: string }[];
  contextWindowLimit?: number;
  workspaceKind?: WorkspaceKind;
  showWorkspaceModePicker?: boolean;
  isSwitchingWorkspaceMode?: boolean;
  onSetWorkspaceMode?: (kind: WorkspaceKind) => Promise<void>;
  onSetMode: (mode: RunMode) => Promise<void>;
  onSendMessage: (
    content: string,
    explicitPinnedSkills?: string[],
    options?: SendMessageExtras,
  ) => Promise<void>;
  onCompactSession?: (focus?: string) => Promise<void>;
  onEnqueueMessage: (content: string) => Promise<void>;
  onSteerMessage: (content: string) => Promise<void>;
  onSteerQueuedMessage: (queueId: string) => Promise<void>;
  onSendQueuedMessageNow: (queueId: string) => Promise<void>;
  onEditQueuedMessage: (queueId: string) => void;
  onRemoveQueuedMessage: (queueId: string) => void;
  onStopStream: () => void;
  onResumeInterrupt: (
    decision: ResumeDecision,
    feedback?: string,
    answers?: QuestionAnswer[],
  ) => Promise<void>;
  onSearchMentionPaths?: (query: string, signal?: AbortSignal) => Promise<MentionCandidate[]>;
  onUploadAttachment?: (file: File, signal?: AbortSignal) => Promise<MessageAttachment>;
  onAskBtw?: (question: string, mentionedPaths?: string[]) => Promise<void>;
  onForkSession?: (title?: string) => Promise<void>;
  onStartReview?: (focus?: string) => Promise<void>;
}

export function Composer({
  availableSkills = EMPTY_SKILLS,
  contextWindowLimit = 128_000,
  workspaceKind = "local",
  showWorkspaceModePicker = false,
  isSwitchingWorkspaceMode = false,
  onSetWorkspaceMode,
  onSetMode,
  onSendMessage,
  onCompactSession,
  onEnqueueMessage,
  onSteerMessage,
  onSteerQueuedMessage,
  onSendQueuedMessageNow,
  onEditQueuedMessage,
  onRemoveQueuedMessage,
  onStopStream,
  onResumeInterrupt,
  onSearchMentionPaths,
  onUploadAttachment,
  onAskBtw,
  onForkSession,
  onStartReview,
}: ComposerProps) {
  const activeSession = useSessionsStore((s) => s.activeSession);
  const isStreaming = useSessionsStore((s) => s.isStreaming);
  const isCompacting = useSessionsStore((s) => s.isCompacting);
  const mode = useSessionsStore((s) => s.mode);
  const streamError = useSessionsStore((s) => s.streamError);
  const composerDraft = useSessionsStore((s) => s.composerDraft);
  const rewoundDraft = useSessionsStore((s) => s.rewoundDraft);
  const setComposerDraft = useSessionsStore((s) => s.setComposerDraft);
  const setStreamError = useSessionsStore((s) => s.setStreamError);

  const sid = activeSession?.id ?? "";
  const rawQueued = useSessionsStore((s) => (sid ? s.queuedBySession[sid] : undefined));
  const queuedMessages = rawQueued ?? EMPTY_QUEUED;
  const isQueuePaused = useSessionsStore((s) => (sid ? Boolean(s.queuePausedBySession[sid]) : false));

  const lastRewoundSeqRef = useRef<number | null>(null);
  const composerRef = useRef<HTMLElement>(null);
  const [composerWidth, setComposerWidth] = useState(0);
  const [isPlanArmed, setIsPlanArmed] = useState(false);

  useEffect(() => {
    setIsPlanArmed(false);
  }, [sid]);

  useEffect(() => {
    const el = composerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const syncWidth = (w: number) => {
      if (w > 0) setComposerWidth(w);
    };
    syncWidth(el.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      syncWidth(entries[0]?.contentRect.width ?? el.getBoundingClientRect().width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (rewoundDraft && rewoundDraft.seq !== lastRewoundSeqRef.current) {
      lastRewoundSeqRef.current = rewoundDraft.seq;
      setComposerDraft(rewoundDraft.text);
    }
  }, [rewoundDraft, setComposerDraft]);

  const pendingInterrupt = activeSession?.pending_interrupt ?? null;
  const hasPendingInterrupt = Boolean(pendingInterrupt);
  const isUserQuestionPending = pendingInterrupt?.kind === "user_question";
  const trimmedDraft = composerDraft.trim();
  const hasStreamingDraft = isStreaming && trimmedDraft.length > 0;
  const trimmedError = streamError?.trim() || "";
  const isNarrowComposer = composerWidth > 0 && composerWidth < NARROW_COMPOSER_THRESHOLD_PX;

  const {
    pendingAttachments,
    readyAttachments,
    hasUploadingAttachment,
    handleAddFiles,
    handleRemoveAttachment,
    clearAttachments,
  } = useComposerAttachments({
    sessionId: sid,
    composerRef,
    isBlocked: isStreaming || hasPendingInterrupt || isCompacting,
    onUploadAttachment,
    onError: setStreamError,
  });

  const handleSubmit = (submitted: string) => {
    const trimmed = submitted.trim();
    const parsedSlash = trimmed ? parseSlashCommandInvocation(trimmed) : null;
    if (parsedSlash) return menus.dispatchSlashCommand(parsedSlash);
    if (hasUploadingAttachment) return setStreamError("Wait for attachments to finish uploading.");
    const uploadedList = readyAttachments
      .map((a) => a.uploaded)
      .filter((a): a is MessageAttachment => Boolean(a));
    if (!trimmed && uploadedList.length === 0) return;

    if (isStreaming) {
      if (!trimmed) return;
      setComposerDraft("");
      setStreamError(null);
      void onEnqueueMessage(trimmed);
      return;
    }
    const mentionedPaths = extractMentionedPaths(trimmed);
    const usePlanForTurn = isPlanArmed;
    setIsPlanArmed(false);
    setComposerDraft("");
    setStreamError(null);
    clearAttachments();
    const hasExtras = uploadedList.length > 0 || mentionedPaths.length > 0 || usePlanForTurn;
    if (hasExtras) {
      void onSendMessage(trimmed, undefined, {
        ...(usePlanForTurn ? { explicitMode: "plan" } : {}),
        ...(uploadedList.length > 0 ? { attachments: uploadedList } : {}),
        ...(mentionedPaths.length > 0 ? { mentionedPaths } : {}),
      });
    } else {
      void onSendMessage(trimmed);
    }
  };

  const menus = useComposerMenus({
    composerRef,
    composerDraft,
    availableSkills,
    isStreaming,
    hasPendingInterrupt,
    readyAttachments,
    hasUploadingAttachment,
    onSetDraft: setComposerDraft,
    onSetError: setStreamError,
    onArmPlan: () => setIsPlanArmed(true),
    onClearAttachments: clearAttachments,
    onSubmitDraft: handleSubmit,
    onSendMessage,
    onCompactSession,
    onAskBtw,
    onForkSession,
    onStartReview,
    onSearchMentionPaths,
  });

  useHotkeys([
    {
      keys: "mod+enter",
      allowInInputs: true,
      isDisabled: !isStreaming || hasPendingInterrupt,
      onPress: () => {
        const current = composerDraft.trim();
        if (current) {
          setComposerDraft("");
          void onSteerMessage(current);
        } else if (queuedMessages.length > 0) {
          void onSteerQueuedMessage(queuedMessages[0].id);
        }
      },
    },
  ]);

  const attachmentPreviewNode =
    isPlanArmed || pendingAttachments.length > 0 ? (
      <ComposerDrawerAttachments
        isPlanArmed={isPlanArmed}
        onDisarmPlan={() => setIsPlanArmed(false)}
        attachments={pendingAttachments}
        onRemoveAttachment={handleRemoveAttachment}
      />
    ) : undefined;

  const drawerNode =
    queuedMessages.length > 0 || attachmentPreviewNode ? (
      <QueuedMessagesDrawer
        queuedMessages={queuedMessages}
        isStreaming={isStreaming}
        isQueuePaused={isQueuePaused}
        isNarrow={isNarrowComposer}
        containerWidth={composerWidth}
        attachmentsSlot={attachmentPreviewNode}
        onSteerQueuedMessage={onSteerQueuedMessage}
        onSendQueuedMessageNow={onSendQueuedMessageNow}
        onEditQueuedMessage={onEditQueuedMessage}
        onRemoveQueuedMessage={onRemoveQueuedMessage}
      />
    ) : undefined;

  const fileOnlySendButton =
    !trimmedDraft && readyAttachments.length > 0 && !isStreaming && !hasPendingInterrupt ? (
      <ChatSendButton
        isDisabled={hasUploadingAttachment}
        onSend={() => handleSubmit(composerDraft)}
      />
    ) : undefined;

  return (
    <VStack ref={composerRef} gap={2} width="100%">
      {trimmedError && (
        <Banner
          status="error"
          collapsible={false}
          title="Run error"
          description={trimmedError}
          endContent={<Button label="Dismiss" variant="ghost" size="sm" onClick={() => setStreamError(null)} />}
        />
      )}
      {isUserQuestionPending && pendingInterrupt && (
        <UserQuestionCard
          pending={pendingInterrupt}
          isStreaming={isStreaming}
          onResumeInterrupt={onResumeInterrupt}
        />
      )}
      {menus.isSlashMenuOpen && (
        <SlashCommandMenu
          items={menus.filteredSlash}
          activeIndex={menus.safeSlashIdx}
          onSelect={(item) => menus.handleSelectSlashItem(item, "execute")}
        />
      )}
      {menus.isMentionMenuOpen && (
        <MentionMenu
          items={menus.mentionItems}
          activeIndex={menus.safeMentionIdx}
          isLoading={menus.isMentionLoading}
          query={menus.activeMention?.query ?? ""}
          onSelect={menus.handleSelectMentionItem}
        />
      )}
      <ChatComposer
        value={composerDraft}
        onChange={(next) => {
          setComposerDraft(next);
          menus.notifyDraftChanged(next);
        }}
        onSubmit={handleSubmit}
        onStop={onStopStream}
        isStopShown={isStreaming && !hasStreamingDraft}
        isDisabled={hasPendingInterrupt || isCompacting}
        placeholder={
          isCompacting
            ? "Compacting conversation context..."
            : isUserQuestionPending
              ? "Answer the question above first..."
              : isStreaming
                ? "Queue follow-up (Enter) · Steer active run · /btw for side question..."
                : isPlanArmed
                  ? PLAN_COMPOSER_PLACEHOLDER
                  : COMPOSER_PLACEHOLDER_BY_MODE[mode]
        }
        drawer={drawerNode}
        sendButton={fileOnlySendButton}
        sendActions={
          hasStreamingDraft ? (
            <ComposerSendActions
              isNarrow={isNarrowComposer}
              onStop={onStopStream}
              onSteer={() => {
                if (!trimmedDraft) return;
                const parsed = parseSlashCommandInvocation(trimmedDraft);
                if (parsed?.kind === "btw") return menus.dispatchSlashCommand(parsed);
                setComposerDraft("");
                void onSteerMessage(trimmedDraft);
              }}
            />
          ) : undefined
        }
        footerActions={
          <ComposerFooterBar
            mode={mode}
            isStreaming={isStreaming}
            hasPendingInterrupt={hasPendingInterrupt}
            isCompacting={isCompacting}
            isNarrow={isNarrowComposer}
            canOpenMentions={Boolean(onSearchMentionPaths)}
            canAttachFiles={Boolean(onUploadAttachment)}
            attachmentCount={pendingAttachments.length}
            contextWindowLimit={contextWindowLimit}
            workspaceKind={workspaceKind}
            showWorkspaceModePicker={showWorkspaceModePicker}
            isSwitchingWorkspaceMode={isSwitchingWorkspaceMode}
            onSetWorkspaceMode={onSetWorkspaceMode}
            onSetMode={onSetMode}
            onToggleSlash={() => {
              menus.resetMenus();
              setComposerDraft(toggleSlashTriggerDraft(composerDraft, menus.isSlashMenuOpen));
            }}
            onToggleMention={() => {
              menus.resetMenus();
              setComposerDraft(toggleMentionTriggerDraft(composerDraft, menus.isMentionMenuOpen));
            }}
            onSelectAttachmentFiles={handleAddFiles}
            onCompact={() => {
              if (onCompactSession) void onCompactSession();
            }}
          />
        }
      />
    </VStack>
  );
}
