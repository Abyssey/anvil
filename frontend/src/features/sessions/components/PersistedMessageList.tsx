import { memo, useMemo } from "react";
import {
  Badge,
  Button,
  Card,
  Collapsible,
  type DropdownMenuOption,
  HStack,
  Markdown,
  MoreMenu,
  Text,
  VStack,
} from "@astryxdesign/core";
import { ArrowUturnLeftIcon, DocumentDuplicateIcon } from "@heroicons/react/24/outline";
import { MARKDOWN_PLUGINS } from "@/shared/markdown";
import { renderCompactIcon } from "@/shared/ui";
import { formatCompactTokenCount } from "../contextUsage";
import {
  computeAssistantTurnDurationMs,
  formatWorkedDuration,
  groupToolCalls,
} from "../toolCallGrouping";
import type { ChatMessage } from "../types";
import { AssistantTurnMessage } from "./AssistantTurnMessage";
import { UserMessageBubble } from "./UserMessageBubble";

interface PersistedAssistantTurnProps {
  message: ChatMessage;
  durationMs: number | null;
  reviewSourceId: string | null;
  isStreaming: boolean;
  isRevertingTurn: boolean;
  openOverrides: Readonly<Record<string, boolean>>;
  onToggleGroup: (id: string, next: boolean) => void;
  onInspectTrail?: () => void;
  onForkFromMessage?: (messageId: string) => Promise<void>;
  onRequestRevert: (messageId: string) => void;
  onSendReviewToSource?: (sourceSessionId: string, reviewContent: string) => Promise<void>;
}

const PersistedAssistantTurn = memo(function PersistedAssistantTurn({
  message,
  durationMs,
  reviewSourceId,
  isStreaming,
  isRevertingTurn,
  openOverrides,
  onToggleGroup,
  onInspectTrail,
  onForkFromMessage,
  onRequestRevert,
  onSendReviewToSource,
}: PersistedAssistantTurnProps) {
  const blocks = useMemo(
    () =>
      Array.isArray(message.tool_calls)
        ? groupToolCalls(message.tool_calls, {
            isStreaming: false,
            hasAssistantTextStarted: message.content.trim().length > 0,
            groupKeyPrefix: message.id,
          })
        : [],
    [message.tool_calls, message.content, message.id],
  );

  const changedCount = message.changed_files?.length ?? 0;
  const canRevert = !message.id.startsWith("local-");
  const stampBadge =
    message.verification_stamp === "passed" ? (
      <Badge label="Verified" variant="green" />
    ) : message.verification_stamp === "failed" ? (
      <Badge label="Checks failed" variant="orange" />
    ) : null;

  const turnMenuItems: DropdownMenuOption[] = canRevert
    ? [
        ...(onForkFromMessage
          ? [
              {
                id: "fork",
                label: "Fork",
                description: "Branch into a new session at this turn",
                icon: renderCompactIcon(DocumentDuplicateIcon),
                onClick: () => void onForkFromMessage(message.id),
              },
            ]
          : []),
        {
          id: "revert",
          label: changedCount > 0 ? `Revert (${changedCount})` : "Revert",
          icon: renderCompactIcon(ArrowUturnLeftIcon),
          onClick: () => onRequestRevert(message.id),
        },
      ]
    : [];

  const hasMeta =
    durationMs !== null ||
    stampBadge !== null ||
    turnMenuItems.length > 0 ||
    Boolean(reviewSourceId && onSendReviewToSource && message.content.trim());

  return (
    <AssistantTurnMessage
      metadata={
        hasMeta ? (
          <HStack gap={2} vAlign="center" wrap="wrap">
            {durationMs !== null &&
              (onInspectTrail ? (
                <Button
                  size="sm"
                  variant="ghost"
                  label={formatWorkedDuration(durationMs)}
                  tooltip="Inspect execution trail"
                  onClick={onInspectTrail}
                />
              ) : (
                <Text type="supporting" color="secondary" hasTabularNumbers>
                  {formatWorkedDuration(durationMs)}
                </Text>
              ))}
            {stampBadge}
            {turnMenuItems.length > 0 && (
              <MoreMenu
                size="sm"
                label="Turn actions"
                alignment="end"
                isDisabled={isStreaming || isRevertingTurn}
                items={turnMenuItems}
              />
            )}
            {reviewSourceId && onSendReviewToSource && message.content.trim() && (
              <Button
                size="sm"
                variant="secondary"
                label="Send feedback to source session"
                tooltip="Paste review findings into the source session composer"
                onClick={() => void onSendReviewToSource(reviewSourceId, message.content)}
              />
            )}
          </HStack>
        ) : undefined
      }
      thinking={message.thinking}
      content={message.content}
      blocks={blocks}
      isStreaming={false}
      openOverrides={openOverrides}
      onToggleGroup={onToggleGroup}
    />
  );
});

export interface PersistedMessageListProps {
  messages: readonly ChatMessage[];
  turnDurationsMs: Readonly<Record<string, number>>;
  isStreaming: boolean;
  isRevertingTurn: boolean;
  openOverrides: Readonly<Record<string, boolean>>;
  onToggleGroup: (id: string, next: boolean) => void;
  onInspectTrail?: () => void;
  onForkFromMessage?: (messageId: string) => Promise<void>;
  onRequestRevert: (messageId: string) => void;
  onSendReviewToSource?: (sourceSessionId: string, reviewContent: string) => Promise<void>;
  onOpenMentionedFile?: (relPath: string) => void;
}

export const PersistedMessageList = memo(function PersistedMessageList({
  messages,
  turnDurationsMs,
  isStreaming,
  isRevertingTurn,
  openOverrides,
  onToggleGroup,
  onInspectTrail,
  onForkFromMessage,
  onRequestRevert,
  onSendReviewToSource,
  onOpenMentionedFile,
}: PersistedMessageListProps) {
  return (
    <>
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
                      <Badge label="Compacted" variant="blue" />
                      <Text type="label" weight="semibold">
                        Context Compacted
                      </Text>
                    </HStack>
                    <Text type="supporting" color="secondary" hasTabularNumbers>
                      {`${formatCompactTokenCount(c.before_tokens)} → ${formatCompactTokenCount(c.after_tokens)} tokens · ${c.compacted_messages} messages${c.focus ? ` · focus: ${c.focus}` : ""}`}
                    </Text>
                  </HStack>
                }
              >
                <VStack paddingBlockStart={2} width="100%">
                  <Markdown contentWidth="100%" density="compact" plugins={MARKDOWN_PLUGINS}>
                    {msg.content}
                  </Markdown>
                </VStack>
              </Collapsible>
            </Card>
          );
        }
        if (msg.role === "user") {
          return (
            <UserMessageBubble
              key={msg.id}
              message={msg}
              onOpenMentionedFile={onOpenMentionedFile}
            />
          );
        }
        const durationMs = computeAssistantTurnDurationMs(messages, idx, turnDurationsMs);
        let reviewSourceId: string | null = null;
        for (let j = idx - 1; j >= 0; j -= 1) {
          const cand = messages[j];
          if (cand.role === "user") {
            reviewSourceId = cand.review_source_session_id ?? null;
            break;
          }
        }
        return (
          <PersistedAssistantTurn
            key={msg.id}
            message={msg}
            durationMs={durationMs}
            reviewSourceId={reviewSourceId}
            isStreaming={isStreaming}
            isRevertingTurn={isRevertingTurn}
            openOverrides={openOverrides}
            onToggleGroup={onToggleGroup}
            onInspectTrail={onInspectTrail}
            onForkFromMessage={onForkFromMessage}
            onRequestRevert={onRequestRevert}
            onSendReviewToSource={onSendReviewToSource}
          />
        );
      })}
    </>
  );
});
