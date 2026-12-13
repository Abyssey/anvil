import { memo, useMemo } from "react";
import {
  Badge,
  Card,
  Collapsible,
  HStack,
  Icon,
  List,
  ListItem,
  ProgressBar,
  StackItem,
  StatusDot,
  Text,
  VStack,
} from "@astryxdesign/core";
import {
  CheckCircleIcon,
  ClockIcon,
  EllipsisHorizontalCircleIcon,
  XCircleIcon,
} from "@heroicons/react/24/outline";
import { extractLatestTodos, type LiveTodoStatus } from "../liveTodos";
import { useSessionsStore } from "../store";

const TODO_ICON: Record<LiveTodoStatus, typeof ClockIcon> = {
  completed: CheckCircleIcon,
  in_progress: ClockIcon,
  cancelled: XCircleIcon,
  pending: EllipsisHorizontalCircleIcon,
};

const TODO_BADGE: Record<LiveTodoStatus, { label: string; variant: "green" | "blue" | "orange" | "neutral" }> = {
  completed: { label: "Done", variant: "green" },
  in_progress: { label: "In progress", variant: "blue" },
  cancelled: { label: "Cancelled", variant: "orange" },
  pending: { label: "Pending", variant: "neutral" },
};

export const LiveTodoBar = memo(function LiveTodoBar() {
  const messages = useSessionsStore((s) => s.messages);
  const streamingToolCalls = useSessionsStore((s) => s.streamingAssistant?.toolCalls ?? null);
  const isStreaming = useSessionsStore((s) => s.isStreaming);

  const summary = useMemo(
    () => extractLatestTodos(messages, streamingToolCalls),
    [messages, streamingToolCalls],
  );
  if (!summary) return null;

  const allDone = summary.completedCount === summary.totalCount;
  const hasActive = Boolean(summary.activeItem);
  const headline = summary.activeItem
    ? summary.activeItem.content
    : allDone
      ? "All tasks completed"
      : `Task checklist (${summary.totalCount} items)`;

  return (
    <Card variant="muted" padding={2} width="100%">
      <Collapsible
        defaultIsOpen={false}
        trigger={
          <HStack hAlign="between" vAlign="center" gap={2} width="100%">
            <StackItem size="fill">
              <HStack gap={1.5} vAlign="center" width="100%">
                <StatusDot
                  variant={allDone ? "success" : hasActive ? "accent" : "neutral"}
                  label={headline}
                  isPulsing={isStreaming && hasActive}
                />
                <Text type="label" weight="semibold" maxLines={1}>
                  {headline}
                </Text>
              </HStack>
            </StackItem>
            <StackItem size="static">
              <HStack gap={2} vAlign="center">
                <Badge
                  label={`${summary.completedCount}/${summary.totalCount}`}
                  variant={allDone ? "green" : "neutral"}
                />
                <VStack width={72}>
                  <ProgressBar
                    label="Task progress"
                    isLabelHidden
                    value={summary.progressPct}
                    max={100}
                    variant={allDone ? "success" : "accent"}
                  />
                </VStack>
              </HStack>
            </StackItem>
          </HStack>
        }
      >
        <VStack paddingBlockStart={2} width="100%">
          <List density="compact" hasDividers={false}>
            {summary.items.map((item, idx) => {
              const badge = TODO_BADGE[item.status];
              return (
                <ListItem
                  key={`${idx}-${item.content.slice(0, 24)}`}
                  itemKey={`${idx}-${item.content.slice(0, 24)}`}
                  align="first-line"
                  startContent={
                    <Icon
                      icon={TODO_ICON[item.status]}
                      size="sm"
                      color={item.status === "completed" ? "primary" : "secondary"}
                    />
                  }
                  label={item.content}
                  endContent={<Badge label={badge.label} variant={badge.variant} />}
                />
              );
            })}
          </List>
        </VStack>
      </Collapsible>
    </Card>
  );
});
