import { useEffect, useMemo, useRef, useState } from "react";
import {
  Banner,
  Button,
  ChatComposer,
  HStack,
  IconButton,
  Kbd,
  SegmentedControl,
  SegmentedControlItem,
  useHotkeys,
  VStack,
} from "@astryxdesign/core";
import { StopIcon } from "@heroicons/react/24/outline";
import { smIcon } from "@/shared/ui";
import { computeContextUsage } from "../contextUsage";
import {
  buildSlashCommandList,
  filterSlashCommands,
  getSlashQuery,
  GRILL_ME_DEFAULT_PROMPT,
  type ParsedSlashCommand,
  parseSlashCommandInvocation,
  type SlashCommandItem,
} from "../slashCommands";
import { useSessionsStore } from "../store";
import type { QuestionAnswer, QueuedPrompt, ResumeDecision, RunMode } from "../types";
import { ContextUsageMeter } from "./ContextUsageMeter";
import { QueuedMessagesDrawer } from "./QueuedMessagesDrawer";
import { SlashCommandMenu } from "./SlashCommandMenu";
import { UserQuestionCard } from "./UserQuestionCard";

const EMPTY_QUEUED: QueuedPrompt[] = [];
const EMPTY_SKILLS: readonly { name: string; description: string }[] = [];
const NARROW_COMPOSER_THRESHOLD_PX = 460;

const PLACEHOLDER_BY_MODE: Record<RunMode, string> = {
  ask: "코드베이스 구조나 동작 원리를 질문하거나 / 명령어를 입력해보세요...",
  plan: "구현 계획을 세우고 승인 후 실행할 작업을 설명해주세요 (/plan, /grill-me)...",
  auto: "탐색부터 수정·검증까지 자율 수행할 작업을 입력해주세요 (/compact, /plan)...",
};

export interface ComposerProps {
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
  onResumeInterrupt: (
    decision: ResumeDecision,
    feedback?: string,
    answers?: QuestionAnswer[],
  ) => Promise<void>;
}

export function Composer({
  pinnedSkills,
  availableSkills = EMPTY_SKILLS,
  contextWindowLimit = 128_000,
  onUnpinSkill,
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
}: ComposerProps) {
  const activeSession = useSessionsStore((s) => s.activeSession);
  const messages = useSessionsStore((s) => s.messages);
  const streamingAssistant = useSessionsStore((s) => s.streamingAssistant);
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
  const [dismissedSlashDraft, setDismissedSlashDraft] = useState<string | null>(null);
  const [slashActiveIdx, setSlashActiveIdx] = useState(0);

  useEffect(() => {
    const el = composerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const syncWidth = (w: number) => {
      if (w > 0) setComposerWidth(w);
    };
    syncWidth(el.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? el.getBoundingClientRect().width;
      syncWidth(w);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const isNarrowComposer = composerWidth > 0 && composerWidth < NARROW_COMPOSER_THRESHOLD_PX;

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

  const slashItems = useMemo(() => buildSlashCommandList(availableSkills), [availableSkills]);
  const slashQuery = !isStreaming && !hasPendingInterrupt ? getSlashQuery(composerDraft) : null;
  const filteredSlash = useMemo(
    () => filterSlashCommands(slashItems, slashQuery),
    [slashItems, slashQuery],
  );
  const isSlashMenuOpen =
    slashQuery !== null && filteredSlash.length > 0 && dismissedSlashDraft !== composerDraft;
  const safeSlashIdx = Math.min(slashActiveIdx, Math.max(0, filteredSlash.length - 1));

  const contextUsage = useMemo(
    () => computeContextUsage(messages, streamingAssistant, contextWindowLimit),
    [messages, streamingAssistant, contextWindowLimit],
  );

  const runParsedSlash = (cmd: ParsedSlashCommand) => {
    setComposerDraft("");
    setStreamError(null);
    if (cmd.kind === "compact") {
      if (!onCompactSession) return;
      if (isStreaming) {
        setStreamError("실행 중인 턴이 끝난 뒤 /compact를 실행해주세요.");
        return;
      }
      void onCompactSession(cmd.focus || undefined);
      return;
    }
    if (cmd.kind === "plan") {
      void (async () => {
        await onSetMode("plan");
        if (cmd.prompt) await onSendMessage(cmd.prompt);
      })();
      return;
    }
    void onSendMessage(cmd.prompt || GRILL_ME_DEFAULT_PROMPT, ["grill-me"]);
  };

  const handleSelectSlashItem = (item: SlashCommandItem, action: "complete" | "execute") => {
    setDismissedSlashDraft(null);
    setSlashActiveIdx(0);
    if (action === "execute") {
      if (item.name === "compact") {
        runParsedSlash({ kind: "compact", focus: "" });
        return;
      }
      if (item.name === "plan") {
        runParsedSlash({ kind: "plan", prompt: "" });
        return;
      }
      if (item.name === "grill-me" && trimmedDraft.toLowerCase() === "/grill-me") {
        runParsedSlash({ kind: "grill-me", prompt: "" });
        return;
      }
    }
    setComposerDraft(`${item.command} `);
  };

  const slashHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  slashHandlerRef.current = (e: KeyboardEvent) => {
    if (!isSlashMenuOpen || e.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      setSlashActiveIdx((idx) => (idx + 1) % filteredSlash.length);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      setSlashActiveIdx((idx) => (idx - 1 + filteredSlash.length) % filteredSlash.length);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setDismissedSlashDraft(composerDraft);
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      handleSelectSlashItem(filteredSlash[safeSlashIdx], "complete");
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      handleSelectSlashItem(filteredSlash[safeSlashIdx], "execute");
    }
  };

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    const onKeyDown = (e: KeyboardEvent) => slashHandlerRef.current(e);
    el.addEventListener("keydown", onKeyDown, true);
    return () => el.removeEventListener("keydown", onKeyDown, true);
  }, []);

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

  const handleSubmit = (submitted: string) => {
    const trimmed = submitted.trim();
    if (!trimmed) return;
    const parsedSlash = parseSlashCommandInvocation(trimmed);
    if (parsedSlash) {
      runParsedSlash(parsedSlash);
      return;
    }
    setComposerDraft("");
    setStreamError(null);
    if (isStreaming) void onEnqueueMessage(trimmed);
    else void onSendMessage(trimmed);
  };

  return (
    <VStack ref={composerRef} gap={2} width="100%">
      {trimmedError && (
        <Banner
          status="error"
          collapsible={false}
          title="실행 오류"
          description={trimmedError}
          endContent={
            <Button label="닫기" variant="ghost" size="sm" onClick={() => setStreamError(null)} />
          }
        />
      )}
      {isUserQuestionPending && pendingInterrupt && (
        <UserQuestionCard
          pending={pendingInterrupt}
          isStreaming={isStreaming}
          onResumeInterrupt={onResumeInterrupt}
        />
      )}
      {isSlashMenuOpen && (
        <SlashCommandMenu
          items={filteredSlash}
          activeIndex={safeSlashIdx}
          onSelect={(item) => handleSelectSlashItem(item, "execute")}
        />
      )}
      <ChatComposer
        value={composerDraft}
        onChange={(next) => {
          setComposerDraft(next);
          if (dismissedSlashDraft !== null && next !== dismissedSlashDraft) {
            setDismissedSlashDraft(null);
          }
          setSlashActiveIdx(0);
        }}
        onSubmit={handleSubmit}
        onStop={onStopStream}
        isStopShown={isStreaming && !hasStreamingDraft}
        isDisabled={hasPendingInterrupt || isCompacting}
        placeholder={
          isCompacting
            ? "대화 컨텍스트를 압축하는 중입니다..."
            : isUserQuestionPending
              ? "위 질문에 먼저 답변해주세요..."
              : isStreaming
                ? "후속 메시지 대기열 추가 (Enter) 또는 즉시 방향 수정 (Steer)..."
                : PLACEHOLDER_BY_MODE[mode]
        }
        drawer={
          pinnedSkills.length > 0 || queuedMessages.length > 0 ? (
            <QueuedMessagesDrawer
              queuedMessages={queuedMessages}
              pinnedSkills={pinnedSkills}
              isStreaming={isStreaming}
              isQueuePaused={isQueuePaused}
              isNarrow={isNarrowComposer}
              containerWidth={composerWidth}
              onSteerQueuedMessage={onSteerQueuedMessage}
              onSendQueuedMessageNow={onSendQueuedMessageNow}
              onEditQueuedMessage={onEditQueuedMessage}
              onRemoveQueuedMessage={onRemoveQueuedMessage}
              onUnpinSkill={onUnpinSkill}
            />
          ) : undefined
        }
        sendActions={
          hasStreamingDraft ? (
            <HStack gap={1} vAlign="center">
              <Button
                label="Steer"
                variant="secondary"
                size="sm"
                tooltip="실행 중인 에이전트에 즉시 반영"
                onClick={() => {
                  if (!trimmedDraft) return;
                  setComposerDraft("");
                  void onSteerMessage(trimmedDraft);
                }}
              />
              {!isNarrowComposer && <Kbd keys="mod+enter" />}
              <IconButton
                label="Stop generation"
                tooltip="중지"
                variant="ghost"
                size="sm"
                icon={smIcon(StopIcon)}
                onClick={onStopStream}
              />
            </HStack>
          ) : undefined
        }
        footerActions={
          <HStack gap={2} vAlign="center" wrap="wrap">
            <SegmentedControl
              label="Execution mode"
              size="sm"
              value={mode}
              isDisabled={isStreaming || hasPendingInterrupt}
              onChange={(val) => void onSetMode(val as RunMode)}
            >
              <SegmentedControlItem value="ask" label="Ask" />
              <SegmentedControlItem value="plan" label="Plan" />
              <SegmentedControlItem value="auto" label="Auto" />
            </SegmentedControl>
            <ContextUsageMeter
              usage={contextUsage}
              isNarrow={isNarrowComposer}
              isStreaming={isStreaming}
              isCompacting={isCompacting}
              onCompact={() => {
                if (onCompactSession) void onCompactSession();
              }}
            />
          </HStack>
        }
      />
    </VStack>
  );
}
