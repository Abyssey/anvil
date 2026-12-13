import {
  Badge,
  ChatToolCalls,
  CodeBlock,
  Collapsible,
  HStack,
  Spinner,
  Text,
  VStack,
  type ChatToolCallItem,
} from "@astryxdesign/core";
import { formatToolTarget, type ExplorationGroupBlock } from "../toolCallGrouping";
import type { ToolCallRecord } from "../types";

export function toChatToolCallItem(tc: ToolCallRecord, index: number): ChatToolCallItem {
  const status =
    tc.status === "running" || tc.status === "pending"
      ? tc.status
      : tc.status === "error" || tc.status === "cancelled"
        ? "error"
        : "complete";
  return {
    key: tc.id || `${tc.name}-${index}`,
    name: tc.name,
    target: formatToolTarget(tc.args, tc.name),
    status,
    node: tc.subagent ?? undefined,
    errorMessage: status === "error" && tc.output ? tc.output.slice(0, 200) : undefined,
    resultDetail: tc.output ? (
      <CodeBlock code={tc.output} language="plaintext" size="sm" maxHeight={160} width="100%" />
    ) : undefined,
  };
}

export interface ExplorationGroupViewProps {
  group: ExplorationGroupBlock;
  isOpen: boolean;
  onToggle: (groupId: string, nextOpen: boolean) => void;
}

export function ExplorationGroupView({
  group,
  isOpen,
  onToggle,
}: ExplorationGroupViewProps) {
  if (group.status === "running") {
    return (
      <HStack gap={2} vAlign="center">
        <Spinner size="sm" shade="subtle" aria-hidden="true" />
        <Text type="supporting" color="secondary">
          {group.activeLabel}
        </Text>
      </HStack>
    );
  }
  const trigger =
    group.errorCount > 0 ? (
      <HStack gap={1.5} vAlign="center">
        <Text type="supporting" color="secondary">
          {group.summaryLabel}
        </Text>
        <Badge label={`${group.errorCount} failed`} variant="orange" />
      </HStack>
    ) : (
      <Text type="supporting" color="secondary">
        {group.summaryLabel}
      </Text>
    );

  return (
    <Collapsible
      isOpen={isOpen}
      onOpenChange={(next) => onToggle(group.id, next)}
      chevronPosition="start"
      trigger={trigger}
    >
      {isOpen ? (
        <VStack gap={0} paddingInlineStart={3}>
          {group.calls.map((tc, i) => (
            <ChatToolCalls
              key={tc.id || `${tc.name}-${i}`}
              calls={[toChatToolCallItem(tc, i)]}
            />
          ))}
        </VStack>
      ) : null}
    </Collapsible>
  );
}
