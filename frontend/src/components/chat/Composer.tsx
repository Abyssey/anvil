import { useEffect, useRef, useState } from "react";
import {
  Badge, Banner, Button, ChatComposer, ChatComposerDrawer, HStack, IconButton, Kbd,
  SegmentedControl, SegmentedControlItem, StackItem, Text, Token, useHotkeys, VStack,
} from "@astryxdesign/core";
import { PaperAirplaneIcon, PencilSquareIcon, StopIcon, XMarkIcon } from "@heroicons/react/24/outline";
import type { RunMode } from "../../api/types";
import { useWorkspace } from "../../state/workspaceContext";
import { smIcon } from "../workspace/AppErrorBoundary";
import { UserQuestionCard } from "./UserQuestionCard";

const PLACEHOLDER_BY_MODE: Record<RunMode, string> = {
  ask: "코드베이스 구조나 동작 원리를 질문해보세요 (읽기 전용)...",
  plan: "구현 계획을 세우고 승인 후 실행할 작업을 설명해주세요...",
  auto: "탐색부터 수정·검증까지 자율 수행할 작업을 입력해주세요...",
};

export function Composer() {
  const { state, actions } = useWorkspace();
  const [localDraft, setLocalDraft] = useState("");
  const isSharedDraft = typeof state.composerDraft === "string" && Boolean(actions.setComposerDraft);
  const draft = isSharedDraft ? (state.composerDraft as string) : localDraft;
  const setDraft = (next: string) => {
    if (actions.setComposerDraft) actions.setComposerDraft(next);
    if (!isSharedDraft) setLocalDraft(next);
  };

  const lastRewoundSeqRef = useRef<number | null>(null);
  useEffect(() => {
    if (state.rewoundDraft && state.rewoundDraft.seq !== lastRewoundSeqRef.current) {
      lastRewoundSeqRef.current = state.rewoundDraft.seq;
      if (actions.setComposerDraft) actions.setComposerDraft(state.rewoundDraft.text);
      setLocalDraft(state.rewoundDraft.text);
    }
  }, [actions, state.rewoundDraft]);

  const pendingInterrupt = state.activeSession?.pending_interrupt ?? null;
  const hasPendingInterrupt = Boolean(pendingInterrupt);
  const isUserQuestionPending = pendingInterrupt?.kind === "user_question";
  const queuedMessages = state.queuedMessages ?? [];
  const trimmedDraft = draft.trim();
  const hasStreamingDraft = state.isStreaming && trimmedDraft.length > 0;
  const trimmedError = state.streamError?.trim() || "";

  useHotkeys([{
    keys: "mod+enter",
    allowInInputs: true,
    isDisabled: !state.isStreaming || hasPendingInterrupt,
    onPress: () => {
      const current = draft.trim();
      if (current) { setDraft(""); void actions.steerMessage?.(current); }
      else if (queuedMessages.length > 0) void actions.steerQueuedMessage?.(queuedMessages[0].id);
    },
  }]);

  const handleSubmit = (submitted: string) => {
    const trimmed = submitted.trim();
    if (!trimmed) return;
    setDraft("");
    actions.dismissStreamError?.();
    if (state.isStreaming) void actions.enqueueMessage?.(trimmed);
    else void actions.sendMessage(trimmed);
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
            actions.dismissStreamError ? (
              <Button label="닫기" variant="ghost" size="sm" onClick={actions.dismissStreamError} />
            ) : undefined
          }
        />
      )}
      {isUserQuestionPending && pendingInterrupt && <UserQuestionCard pending={pendingInterrupt} />}
      <ChatComposer
        value={draft}
        onChange={setDraft}
        onSubmit={handleSubmit}
        onStop={actions.stopStream}
        isStopShown={state.isStreaming && !hasStreamingDraft}
        isDisabled={hasPendingInterrupt}
        placeholder={
          isUserQuestionPending ? "위 질문에 먼저 답변해주세요..."
          : state.isStreaming ? "후속 메시지 대기열 추가 (Enter) 또는 즉시 방향 수정 (Steer)..."
          : PLACEHOLDER_BY_MODE[state.mode]
        }
        drawer={state.pinnedSkills.length > 0 || queuedMessages.length > 0 ? (
          <ChatComposerDrawer>
            <VStack gap={2} width="100%">
              {queuedMessages.length > 0 && (
                <VStack gap={1.5} width="100%">
                  <HStack hAlign="between" vAlign="center" gap={2}>
                    <HStack gap={1.5} vAlign="center">
                      <Text type="label" weight="semibold">{`Queued (${queuedMessages.length})`}</Text>
                      {Boolean(state.isQueuePaused) && !state.isStreaming && <Badge label="Paused" variant="warning" />}
                    </HStack>
                    {state.isStreaming && (
                      <HStack gap={1} vAlign="center">
                        <Text type="supporting" color="secondary">Steer</Text>
                        <Kbd keys="mod+enter" />
                      </HStack>
                    )}
                  </HStack>
                  {queuedMessages.map((item, idx) => (
                    <HStack key={item.id} gap={2} vAlign="center" width="100%">
                      <StackItem size="static"><Kbd keys={String(idx + 1)} /></StackItem>
                      <StackItem size="fill">
                        <HStack gap={1.5} vAlign="center" width="100%">
                          <StackItem size="fill"><Text type="body" size="sm" maxLines={1}>{item.content}</Text></StackItem>
                          {item.pinnedSkills.map((pin) => <StackItem key={pin} size="static"><Kbd keys={`/${pin}`} /></StackItem>)}
                        </HStack>
                      </StackItem>
                      <StackItem size="static">
                        <HStack gap={1} vAlign="center">
                          {state.isStreaming ? (
                            <Button label="Steer" variant="secondary" size="sm"
                              tooltip="다음 스텝에 즉시 반영"
                              onClick={() => void actions.steerQueuedMessage?.(item.id)} />
                          ) : (
                            <IconButton label={`Send queued message ${idx + 1}`} tooltip="지금 전송" variant="primary"
                              size="sm" icon={smIcon(PaperAirplaneIcon)}
                              onClick={() => void actions.sendQueuedMessageNow?.(item.id)} />
                          )}
                          <IconButton label={`Edit queued message ${idx + 1}`} tooltip="입력창에서 수정"
                            variant="ghost" size="sm" icon={smIcon(PencilSquareIcon)}
                            onClick={() => actions.editQueuedMessage?.(item.id)} />
                          <IconButton label={`Remove queued message ${idx + 1}`} tooltip="대기열에서 제거"
                            variant="ghost" size="sm" icon={smIcon(XMarkIcon)}
                            onClick={() => actions.removeQueuedMessage?.(item.id)} />
                        </HStack>
                      </StackItem>
                    </HStack>
                  ))}
                </VStack>
              )}
              {state.pinnedSkills.length > 0 && (
                <HStack gap={1.5} vAlign="center" wrap="wrap">
                  {state.pinnedSkills.map((s) => (
                    <Token key={s} label={`/${s}`} size="sm" color="purple" onRemove={() => actions.unpinSkill(s)} />
                  ))}
                </HStack>
              )}
            </VStack>
          </ChatComposerDrawer>
        ) : undefined}
        sendActions={hasStreamingDraft ? (
          <HStack gap={1} vAlign="center">
            <Button label="Steer" variant="secondary" size="sm" tooltip="실행 중인 에이전트에 즉시 반영"
              onClick={() => { if (!trimmedDraft) return; setDraft(""); void actions.steerMessage?.(trimmedDraft); }}
            />
            <Kbd keys="mod+enter" />
            <IconButton label="Stop generation" tooltip="중지" variant="ghost" size="sm" icon={smIcon(StopIcon)}
              onClick={actions.stopStream} />
          </HStack>
        ) : undefined}
        footerActions={
          <SegmentedControl label="Execution mode" size="sm" value={state.mode}
            isDisabled={state.isStreaming || hasPendingInterrupt}
            onChange={(val) => void actions.setMode(val as RunMode)}>
            <SegmentedControlItem value="ask" label="Ask" />
            <SegmentedControlItem value="plan" label="Plan" />
            <SegmentedControlItem value="auto" label="Auto" />
          </SegmentedControl>
        }
      />
    </VStack>
  );
}
