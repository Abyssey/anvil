import {
  Badge,
  Card,
  ChatToolCalls,
  Collapsible,
  Divider,
  HStack,
  Icon,
  Markdown,
  Spinner,
  StackItem,
  Text,
  VStack,
} from "@astryxdesign/core";
import {
  CpuChipIcon,
  MagnifyingGlassIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "@heroicons/react/24/outline";
import { MARKDOWN_PLUGINS } from "@/shared/markdown";
import type { SubagentGroupBlock, SubagentRole, SubagentRunItem } from "../toolCallGrouping";
import { toChatToolCallItem } from "./ExplorationGroupView";

const ROLE_META: Record<
  SubagentRole,
  { variant: "purple" | "blue" | "cyan"; icon: typeof CpuChipIcon }
> = {
  reviewer: { variant: "purple", icon: ShieldCheckIcon },
  explorer: { variant: "blue", icon: MagnifyingGlassIcon },
  general: { variant: "cyan", icon: CpuChipIcon },
};

function renderStatusBadge(item: SubagentRunItem) {
  if (item.status === "running") return null;
  if (item.status === "error") return <Badge label="Failed" variant="red" />;
  if (item.role === "reviewer" && item.findingCounts) {
    if (item.findingCounts.important > 0) {
      return <Badge label={`${item.findingCounts.important} Important`} variant="orange" />;
    }
    if (item.findingCounts.nit > 0) {
      return <Badge label={`Clean · ${item.findingCounts.nit} Nit`} variant="green" />;
    }
    return <Badge label="Review clean" variant="green" />;
  }
  return null;
}

export interface SubagentGroupViewProps {
  group: SubagentGroupBlock;
  openOverrides: Readonly<Record<string, boolean>>;
  onToggle: (itemId: string, nextOpen: boolean) => void;
}

export function SubagentGroupView({
  group,
  openOverrides,
  onToggle,
}: SubagentGroupViewProps) {
  return (
    <VStack gap={1} paddingBlockStart={1} paddingBlockEnd={1.5} width="100%">
      {group.isParallel && (
        <HStack gap={1.5} vAlign="center">
          {group.runningCount > 0 ? (
            <Spinner size="sm" shade="subtle" aria-hidden="true" />
          ) : (
            <Icon icon={SparklesIcon} size="sm" color="secondary" />
          )}
          <Text type="supporting" color="secondary" hasTabularNumbers>
            {group.runningCount > 0
              ? `Running ${group.items.length} subagents (${group.runningCount} active)`
              : `Completed ${group.items.length} subagents`}
          </Text>
        </HStack>
      )}
      <VStack gap={1.5} width="100%">
        {group.items.map((item) => {
          const hasNested = item.nestedCalls.length > 0;
          const hasReport = item.output.trim().length > 0;
          const expandable = hasNested || hasReport;
          const autoOpen = item.role === "reviewer" && (item.findingCounts?.important ?? 0) > 0;
          const isOpen = expandable ? (openOverrides[item.id] ?? autoOpen) : false;
          const statusBadge = renderStatusBadge(item);
          const meta = ROLE_META[item.role];
          return (
            <Card key={item.id} variant="muted" width="100%">
              <Collapsible
                isOpen={isOpen}
                isDisabled={!expandable}
                onOpenChange={(next) => onToggle(item.id, next)}
                chevronPosition="end"
                trigger={
                  <VStack gap={0.5} width="100%">
                    <HStack hAlign="between" vAlign="center" gap={1.5} wrap="wrap" width="100%">
                      <HStack gap={1.5} vAlign="center" wrap="wrap">
                        <StackItem size="static">
                          {item.status === "running" ? (
                            <Spinner size="sm" shade="subtle" aria-hidden="true" />
                          ) : (
                            <Icon
                              icon={meta.icon}
                              size="sm"
                              color={item.status === "error" ? "error" : "secondary"}
                            />
                          )}
                        </StackItem>
                        <StackItem size="static">
                          <Badge label={item.roleLabel} variant={meta.variant} />
                        </StackItem>
                        <Text type="label" weight="semibold">
                          {item.description}
                        </Text>
                      </HStack>
                      {statusBadge && <StackItem size="static">{statusBadge}</StackItem>}
                    </HStack>
                    <Text type="supporting" color="secondary" hasTabularNumbers>
                      {item.status === "running" ? item.activeLabel : item.summaryLabel}
                    </Text>
                  </VStack>
                }
              >
                {isOpen && expandable ? (
                  <VStack gap={3} paddingBlockStart={0.5} width="100%">
                    <Divider />
                    <VStack gap={4} width="100%">
                      {hasNested && (
                        <VStack gap={0.5} width="100%">
                          <Text type="supporting" color="secondary" hasTabularNumbers>
                            {`Tool calls (${item.nestedCalls.length})`}
                          </Text>
                          <VStack gap={0} width="100%">
                            {item.nestedCalls.map((tc, idx) => (
                              <ChatToolCalls
                                key={tc.id || `${tc.name}-${idx}`}
                                calls={[toChatToolCallItem({ ...tc, subagent: null }, idx)]}
                              />
                            ))}
                          </VStack>
                        </VStack>
                      )}
                      {hasReport && (
                        <VStack gap={0.5} width="100%">
                          {!/^\s*#{1,6}\s+\S/.test(item.output) && (
                            <Text type="supporting" color="secondary">
                              {item.role === "reviewer" ? "Independent code review" : "Subagent report"}
                            </Text>
                          )}
                          <Markdown
                            contentWidth="100%"
                            density="compact"
                            headingLevelStart={4}
                            plugins={MARKDOWN_PLUGINS}
                          >
                            {item.output}
                          </Markdown>
                        </VStack>
                      )}
                    </VStack>
                  </VStack>
                ) : null}
              </Collapsible>
            </Card>
          );
        })}
      </VStack>
    </VStack>
  );
}
