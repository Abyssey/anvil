import {
  Badge,
  Button,
  ChatComposerDrawer,
  HStack,
  IconButton,
  Kbd,
  StackItem,
  Text,
  Token,
  VStack,
} from "@astryxdesign/core";
import { PaperAirplaneIcon, PencilSquareIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { smIcon } from "@/shared/ui";
import type { QueuedPrompt } from "../types";

export interface QueuedMessagesDrawerProps {
  queuedMessages: readonly QueuedPrompt[];
  pinnedSkills: readonly string[];
  isStreaming: boolean;
  isQueuePaused: boolean;
  isNarrow: boolean;
  containerWidth?: number;
  onSteerQueuedMessage: (queueId: string) => Promise<void>;
  onSendQueuedMessageNow: (queueId: string) => Promise<void>;
  onEditQueuedMessage: (queueId: string) => void;
  onRemoveQueuedMessage: (queueId: string) => void;
  onUnpinSkill: (name: string) => void;
}

export function QueuedMessagesDrawer({
  queuedMessages,
  pinnedSkills,
  isStreaming,
  isQueuePaused,
  isNarrow,
  containerWidth,
  onSteerQueuedMessage,
  onSendQueuedMessageNow,
  onEditQueuedMessage,
  onRemoveQueuedMessage,
  onUnpinSkill,
}: QueuedMessagesDrawerProps) {
  const contentMaxWidth =
    containerWidth && containerWidth > 48
      ? Math.max(180, Math.floor(containerWidth - 32))
      : undefined;
  const renderActions = (item: QueuedPrompt, idx: number) => (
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
  );

  return (
    <ChatComposerDrawer>
      <StackItem size="fill">
        <VStack gap={2} width="100%" maxWidth={contentMaxWidth}>
          {queuedMessages.length > 0 && (
            <VStack gap={1.5} width="100%">
              <HStack hAlign="between" vAlign="center" gap={2} width="100%">
                <HStack gap={1.5} vAlign="center">
                  <Text type="label" weight="semibold">
                    {`Queued (${queuedMessages.length})`}
                  </Text>
                  {isQueuePaused && !isStreaming && <Badge label="Paused" variant="warning" />}
                </HStack>
                {isStreaming && !isNarrow && (
                  <HStack gap={1} vAlign="center">
                    <Text type="supporting" color="secondary">
                      Steer
                    </Text>
                    <Kbd keys="mod+enter" />
                  </HStack>
                )}
              </HStack>
              {queuedMessages.map((item, idx) =>
                isNarrow ? (
                  <VStack key={item.id} gap={1} width="100%">
                    <HStack gap={2} vAlign="start" width="100%">
                      <StackItem size="static">
                        <Kbd keys={String(idx + 1)} />
                      </StackItem>
                      <StackItem size="fill">
                        <Text type="body" size="sm" maxLines={2}>
                          {item.content}
                        </Text>
                      </StackItem>
                    </HStack>
                    <HStack hAlign="between" vAlign="center" gap={1.5} width="100%" wrap="wrap">
                      <HStack gap={1} vAlign="center" wrap="wrap">
                        {item.pinnedSkills.map((pin) => (
                          <Kbd key={pin} keys={`/${pin}`} />
                        ))}
                      </HStack>
                      {renderActions(item, idx)}
                    </HStack>
                  </VStack>
                ) : (
                  <HStack key={item.id} gap={2} vAlign="center" width="100%">
                    <StackItem size="static">
                      <Kbd keys={String(idx + 1)} />
                    </StackItem>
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
                    {renderActions(item, idx)}
                  </HStack>
                ),
              )}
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
      </StackItem>
    </ChatComposerDrawer>
  );
}
