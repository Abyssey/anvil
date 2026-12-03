import { useEffect, useRef } from "react";
import {
  Badge,
  Banner,
  Button,
  ChatComposer,
  ChatComposerDrawer,
  HStack,
  IconButton,
  Kbd,
  SegmentedControl,
  SegmentedControlItem,
  StackItem,
  Text,
  Token,
  useHotkeys,
  VStack,
} from "@astryxdesign/core";
import { PaperAirplaneIcon, PencilSquareIcon, StopIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { smIcon } from "@/shared/ui";
import { useSessionsStore } from "../store";
import type { QuestionAnswer, QueuedPrompt, ResumeDecision, RunMode } from "../types";
import { UserQuestionCard } from "./UserQuestionCard";

const EMPTY_QUEUED: QueuedPrompt[] = [];

const PLACEHOLDER_BY_MODE: Record<RunMode, string> = {
  ask: "코드베이스 구조나 동작 원리를 질문해보세요 (읽기 전용)...",
  plan: "구현 계획을 세우고 승인 후 실행할 작업을 설명해주세요...",
  auto: "탐색부터 수정·검증까지 자율 수행할 작업을 입력해주세요...",
};

export interface ComposerProps {
  pinnedSkills: readonly string[];
  onUnpinSkill: (name: string) => void;
  onSetMode: (mode: RunMode) => Promise<void>;
  onSendMessage: (content: string) => Promise<void>;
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
  onUnpinSkill,
  onSetMode,
  onSendMessage,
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
  const isStreaming = useSessionsStore((s) => s.isStreaming);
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
    setComposerDraft("");
    setStreamError(null);
    if (isStreaming) void onEnqueueMessage(trimmed);
    else void onSendMessage(trimmed);
  };

  return (
    <VStack gap={2} width="100%">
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
      <ChatComposer
        value={composerDraft}
        onChange={setComposerDraft}
        onSubmit={handleSubmit}
        onStop={onStopStream}
        isStopShown={isStreaming && !hasStreamingDraft}
        isDisabled={hasPendingInterrupt}
        placeholder={
          isUserQuestionPending
            ? "위 질문에 먼저 답변해주세요..."
            : isStreaming
              ? "후속 메시지 대기열 추가 (Enter) 또는 즉시 방향 수정 (Steer)..."
              : PLACEHOLDER_BY_MODE[mode]
        }
        drawer={
          pinnedSkills.length > 0 || queuedMessages.length > 0 ? (
            <ChatComposerDrawer>
              <VStack gap={2} width="100%">
                {queuedMessages.length > 0 && (
                  <VStack gap={1.5} width="100%">
                    <HStack hAlign="between" vAlign="center" gap={2}>
                      <HStack gap={1.5} vAlign="center">
                        <Text type="label" weight="semibold">
                          {`Queued (${queuedMessages.length})`}
                        </Text>
                        {isQueuePaused && !isStreaming && <Badge label="Paused" variant="warning" />}
                      </HStack>
                      {isStreaming && (
                        <HStack gap={1} vAlign="center">
                          <Text type="supporting" color="secondary">
                            Steer
                          </Text>
                          <Kbd keys="mod+enter" />
                        </HStack>
                      )}
                    </HStack>
                    {queuedMessages.map((item, idx) => (
                      <HStack key={item.id} gap={2} vAlign="center" width="100%">
                        <StackItem size="static">
                          <Kbd keys={String(idx + 1)} />
                        </StackItem>
                        <StackItem size="fill">
                          <HStack gap={1.5} vAlign="center" width="100%">
                            <StackItem size="fill">
                              <Text type="body" size="sm" maxLines={1}>
                                {item.content}
                              </Text>
                            </StackItem>
                            {item.pinnedSkills.map((pin) => (
                              <StackItem key={pin} size="static">
                                <Kbd keys={`/${pin}`} />
                              </StackItem>
                            ))}
                          </HStack>
                        </StackItem>
                        <StackItem size="static">
                          <HStack gap={1} vAlign="center">
                            {isStreaming ? (
                              <Button
                                label="Steer"
                                variant="secondary"
                                size="sm"
                                tooltip="다음 스텝에 즉시 반영"
                                onClick={() => void onSteerQueuedMessage(item.id)}
                              />
                            ) : (
                              <IconButton
                                label={`Send queued message ${idx + 1}`}
                                tooltip="지금 전송"
                                variant="primary"
                                size="sm"
                                icon={smIcon(PaperAirplaneIcon)}
                                onClick={() => void onSendQueuedMessageNow(item.id)}
                              />
                            )}
                            <IconButton
                              label={`Edit queued message ${idx + 1}`}
                              tooltip="입력창에서 수정"
                              variant="ghost"
                              size="sm"
                              icon={smIcon(PencilSquareIcon)}
                              onClick={() => onEditQueuedMessage(item.id)}
                            />
                            <IconButton
                              label={`Remove queued message ${idx + 1}`}
                              tooltip="대기열에서 제거"
                              variant="ghost"
                              size="sm"
                              icon={smIcon(XMarkIcon)}
                              onClick={() => onRemoveQueuedMessage(item.id)}
                            />
                          </HStack>
                        </StackItem>
                      </HStack>
                    ))}
                  </VStack>
                )}
                {pinnedSkills.length > 0 && (
                  <HStack gap={1.5} vAlign="center" wrap="wrap">
                    {pinnedSkills.map((s) => (
                      <Token
                        key={s}
                        label={`/${s}`}
                        size="sm"
                        color="purple"
                        onRemove={() => onUnpinSkill(s)}
                      />
                    ))}
                  </HStack>
                )}
              </VStack>
            </ChatComposerDrawer>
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
              <Kbd keys="mod+enter" />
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
        }
      />
    </VStack>
  );
}
