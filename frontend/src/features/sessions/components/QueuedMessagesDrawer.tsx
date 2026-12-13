import type { ReactNode } from "react";
import {
  Badge,
  Button,
  ChatComposerDrawer,
  HStack,
  IconButton,
  Kbd,
  StackItem,
  Text,
  VStack,
} from "@astryxdesign/core";
import { PaperAirplaneIcon, PencilSquareIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { renderCompactIcon } from "@/shared/ui";
import type { QueuedPrompt } from "../types";

export interface QueuedMessagesDrawerProps {
  queuedMessages: readonly QueuedPrompt[];
  isStreaming: boolean;
  isQueuePaused: boolean;
  isNarrow: boolean;
  containerWidth?: number;
  attachmentsSlot?: ReactNode;
  onSteerQueuedMessage: (queueId: string) => Promise<void>;
  onSendQueuedMessageNow: (queueId: string) => Promise<void>;
  onEditQueuedMessage: (queueId: string) => void;
  onRemoveQueuedMessage: (queueId: string) => void;
}

export function QueuedMessagesDrawer({
  queuedMessages,
  isStreaming,
  isQueuePaused,
  isNarrow,
  containerWidth,
  attachmentsSlot,
  onSteerQueuedMessage,
  onSendQueuedMessageNow,
  onEditQueuedMessage,
  onRemoveQueuedMessage,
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
            tooltip="Apply immediately at next step"
            onClick={() => void onSteerQueuedMessage(item.id)}
          />
        ) : (
          <IconButton
            label={`Send queued message ${idx + 1}`}
            tooltip="Send now"
            variant="primary"
            size="sm"
            icon={renderCompactIcon(PaperAirplaneIcon)}
            onClick={() => void onSendQueuedMessageNow(item.id)}
          />
        )}
        <IconButton
          label={`Edit queued message ${idx + 1}`}
          tooltip="Edit in composer"
          variant="ghost"
          size="sm"
          icon={renderCompactIcon(PencilSquareIcon)}
          onClick={() => onEditQueuedMessage(item.id)}
        />
        <IconButton
          label={`Remove queued message ${idx + 1}`}
          tooltip="Remove from queue"
          variant="ghost"
          size="sm"
          icon={renderCompactIcon(XMarkIcon)}
          onClick={() => onRemoveQueuedMessage(item.id)}
        />
      </HStack>
    </StackItem>
  );

  return (
    <ChatComposerDrawer>
      <StackItem size="fill">
        <VStack gap={2} width="100%" maxWidth={contentMaxWidth}>
          {attachmentsSlot}
          {queuedMessages.length > 0 && (
            <VStack gap={1.5} width="100%">
              <HStack hAlign="between" vAlign="center" gap={2} width="100%">
                <HStack gap={1.5} vAlign="center">
                  <Text type="label" weight="semibold">
                    {`Queued (${queuedMessages.length})`}
                  </Text>
                  {isQueuePaused && !isStreaming && <Badge label="Paused" variant="orange" />}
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
        </VStack>
      </StackItem>
    </ChatComposerDrawer>
  );
}
