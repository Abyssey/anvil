import { useEffect, useRef, useState } from "react";
import {
  Badge, Button, ChatComposer, ChatComposerDrawer, HStack, IconButton, Kbd,
  SegmentedControl, SegmentedControlItem, StackItem, Text, Token, useHotkeys, VStack,
} from "@astryxdesign/core";
import { PaperAirplaneIcon, PencilSquareIcon, StopIcon, XMarkIcon } from "@heroicons/react/24/outline";
import type { RunMode } from "../../api/types";
import { useWorkspace } from "../../state/workspaceContext";
import { smIcon } from "../workspace/AppErrorBoundary";
import { UserQuestionCard } from "./UserQuestionCard";
const PLACEHOLDER_BY_MODE: Record<RunMode, string> = {
  ask: "Ask about this codebase (read-only exploration)...",
  plan: "Describe a task to plan, approve, and implement...",
  auto: "Describe a task to execute autonomously...",
};

export function Composer() {
  const { state, actions } = useWorkspace();
  const [draft, setDraft] = useState("");
  const lastRewoundSeqRef = useRef<number | null>(null);
  useEffect(() => {
    if (state.rewoundDraft && state.rewoundDraft.seq !== lastRewoundSeqRef.current) {
      lastRewoundSeqRef.current = state.rewoundDraft.seq;
      setDraft(state.rewoundDraft.text);
    }
  }, [state.rewoundDraft]);
  const pendingInterrupt = state.activeSession?.pending_interrupt ?? null;
  const hasPendingInterrupt = Boolean(pendingInterrupt);
  const isUserQuestionPending = pendingInterrupt?.kind === "user_question";
  const queuedMessages = state.queuedMessages ?? [];
  const trimmedDraft = draft.trim();
  const hasStreamingDraft = state.isStreaming && trimmedDraft.length > 0;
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
    if (state.isStreaming) void actions.enqueueMessage?.(trimmed);
    else void actions.sendMessage(trimmed);
  };
  return (
    <VStack gap={2} width="100%">
      {isUserQuestionPending && pendingInterrupt && <UserQuestionCard pending={pendingInterrupt} />}
      <ChatComposer
        value={draft}
        onChange={setDraft}
        onSubmit={handleSubmit}
        onStop={actions.stopStream}
        isStopShown={state.isStreaming && !hasStreamingDraft}
        isDisabled={hasPendingInterrupt}
        placeholder={
          isUserQuestionPending ? "Answer the question above to continue..."
          : state.isStreaming ? "Queue follow-up (Enter) or steer active run..."
          : PLACEHOLDER_BY_MODE[state.mode]
        }
        status={state.streamError ? { type: "error", message: state.streamError } : undefined}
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
                              tooltip="Inject immediately at next step"
                              onClick={() => void actions.steerQueuedMessage?.(item.id)} />
                          ) : (
                            <IconButton label={`Send queued message ${idx + 1}`} tooltip="Send now" variant="primary"
                              size="sm" icon={smIcon(PaperAirplaneIcon)}
                              onClick={() => void actions.sendQueuedMessageNow?.(item.id)} />
                          )}
                          <IconButton label={`Edit queued message ${idx + 1}`} tooltip="Edit in composer"
                            variant="ghost" size="sm" icon={smIcon(PencilSquareIcon)}
                            onClick={() => actions.editQueuedMessage?.(item.id)} />
                          <IconButton label={`Remove queued message ${idx + 1}`} tooltip="Remove from queue"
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
            <Button label="Steer" variant="secondary" size="sm" tooltip="Steer active run now"
              onClick={() => { if (!trimmedDraft) return; setDraft(""); void actions.steerMessage?.(trimmedDraft); }}
            />
            <Kbd keys="mod+enter" />
            <IconButton label="Stop generation" tooltip="Stop" variant="ghost" size="sm" icon={smIcon(StopIcon)}
              onClick={actions.stopStream} />
          </HStack>
        ) : undefined}
        footerActions={
          <SegmentedControl label="Execution mode" size="sm" value={state.mode} isDisabled={state.isStreaming}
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
