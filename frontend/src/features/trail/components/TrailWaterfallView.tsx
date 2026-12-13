import {
  Badge,
  Collapsible,
  Divider,
  EmptyState,
  HStack,
  Icon,
  List,
  ListItem,
  ProgressBar,
  StackItem,
  StatusDot,
  Text,
  VStack,
  type StatusDotVariant,
} from "@astryxdesign/core";
import { SparklesIcon } from "@heroicons/react/24/outline";
import { formatDurationCompact } from "../trace/toolSummary";
import type {
  TrailInspectPayload,
  WaterfallSpanKind,
  WaterfallSpanNode,
  WaterfallSpanStatus,
  WaterfallTurnModel,
} from "../trace/types";
import type { TrailInspectorSelection } from "./inspector/InspectorPrimitives";

const KIND_BADGE_LABEL: Record<WaterfallSpanKind, string> = {
  reasoning: "LLM",
  subagent: "AGENT",
  tool: "TOOL",
  guardrail: "GUARD",
  interrupt: "HOLD",
};

const KIND_BADGE_VARIANT: Record<WaterfallSpanKind, "orange" | "neutral"> = {
  reasoning: "neutral",
  subagent: "neutral",
  tool: "neutral",
  guardrail: "orange",
  interrupt: "orange",
};

const STATUS_DOT_VARIANT: Record<WaterfallSpanStatus, StatusDotVariant> = {
  running: "accent",
  success: "neutral",
  warning: "warning",
  error: "error",
  pending: "neutral",
};

function renderExceptionBadge(span: WaterfallSpanNode) {
  if (span.status === "error") return <Badge label="Failed" variant="red" />;
  if (span.status === "warning") return <Badge label="Held" variant="orange" />;
  if (span.status === "running") return <Badge label="Running" variant="blue" />;
  if (span.isBottleneck) return <Badge label={`Slow ${span.sharePct}%`} variant="orange" />;
  return null;
}

function renderSpanRow(
  span: WaterfallSpanNode,
  isSelected: (id: string) => boolean,
  onInspectPayload: (taskId: string, payload: TrailInspectPayload) => void,
) {
  const barVariant =
    span.status === "error"
      ? "error"
      : span.status === "warning" || span.isBottleneck
        ? "warning"
        : span.status === "running"
          ? "accent"
          : "neutral";
  const tokLabel =
    span.kind === "reasoning" && (span.inputTokens || span.outputTokens)
      ? `${(span.inputTokens ?? 0).toLocaleString()}→${(span.outputTokens ?? 0).toLocaleString()} tok`
      : null;

  return (
    <ListItem
      key={span.id}
      itemKey={span.id}
      align="first-line"
      isSelected={isSelected(span.id)}
      onClick={() => onInspectPayload(span.id, span.inspect)}
      startContent={
        <HStack gap={1.5} vAlign="center">
          <StatusDot
            variant={STATUS_DOT_VARIANT[span.status]}
            label={span.status}
            isPulsing={span.status === "running"}
          />
          <Badge label={KIND_BADGE_LABEL[span.kind]} variant={KIND_BADGE_VARIANT[span.kind]} />
        </HStack>
      }
      label={span.label}
      description={span.target}
      endContent={
        <HStack gap={2} vAlign="center" wrap="wrap">
          {tokLabel && (
            <Text type="supporting" color="secondary" hasTabularNumbers>
              {tokLabel}
            </Text>
          )}
          {span.sharePct > 0 && (
            <StackItem size="static">
              <VStack width={64}>
                <ProgressBar
                  label={`${span.label} duration share ${span.sharePct}%`}
                  isLabelHidden
                  value={span.sharePct}
                  max={100}
                  variant={barVariant}
                />
              </VStack>
            </StackItem>
          )}
          {span.durationMs != null && (
            <Text type="supporting" color="secondary" hasTabularNumbers>
              {formatDurationCompact(span.durationMs)}
            </Text>
          )}
          {renderExceptionBadge(span)}
        </HStack>
      }
    />
  );
}

export interface TrailWaterfallViewProps {
  turns: readonly WaterfallTurnModel[];
  inspectorSelection: TrailInspectorSelection | null;
  onInspectPayload: (taskId: string, payload: TrailInspectPayload) => void;
}

export function TrailWaterfallView({
  turns,
  inspectorSelection,
  onInspectPayload,
}: TrailWaterfallViewProps) {
  const isSelected = (id: string): boolean =>
    inspectorSelection?.mode === "task" && inspectorSelection.taskId === id;

  if (turns.length === 0) {
    return (
      <EmptyState
        isCompact
        icon={<Icon icon={SparklesIcon} size="md" color="secondary" />}
        title="No execution trace yet"
        description="Send a message to inspect model reasoning, tool latency, token usage, and guardrails in real time."
      />
    );
  }

  return (
    <VStack gap={3} width="100%">
      {turns.map((turn, idx) => {
        const flatSpans = turn.spans.filter((sp) => sp.kind !== "subagent");
        const subagentSpans = turn.spans.filter((sp) => sp.kind === "subagent");
        const turnMeta: string[] = [formatDurationCompact(turn.durationMs)];
        if (turn.inputTokens + turn.outputTokens > 0) {
          turnMeta.push(
            `${turn.inputTokens.toLocaleString()}→${turn.outputTokens.toLocaleString()} tok`,
          );
        }

        return (
          <VStack key={turn.assistantMessageId} gap={2} width="100%">
            {idx > 0 && <Divider />}
            <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
              <HStack gap={1.5} vAlign="center">
                {turn.isStreaming && <StatusDot variant="accent" label="Running" isPulsing />}
                <Text type="label" weight="semibold">
                  {`Turn ${turn.turnIndex}`}
                </Text>
                <Text type="supporting" color="secondary" hasTabularNumbers>
                  {turnMeta.join(" · ")}
                </Text>
              </HStack>
              <HStack gap={1} vAlign="center" wrap="wrap">
                {turn.errorCount > 0 && (
                  <Badge label={`${turn.errorCount} failed`} variant="red" />
                )}
                {turn.guardrailCount > 0 && (
                  <Badge label={`${turn.guardrailCount} blocked`} variant="orange" />
                )}
                {turn.verificationStamp === "passed" && (
                  <Badge label="Verified" variant="green" />
                )}
                {turn.verificationStamp === "failed" && (
                  <Badge label="Checks failed" variant="red" />
                )}
              </HStack>
            </HStack>

            {turn.userPrompt && (
              <Text type="supporting" color="secondary" maxLines={2}>
                {turn.userPrompt}
              </Text>
            )}

            {turn.spans.length === 0 ? (
              <Text type="supporting" color="secondary">
                No spans match the current filter.
              </Text>
            ) : (
              <VStack gap={1} width="100%">
                {flatSpans.length > 0 && (
                  <List density="compact" hasDividers={false}>
                    {flatSpans.map((sp) => renderSpanRow(sp, isSelected, onInspectPayload))}
                  </List>
                )}

                {subagentSpans.map((sub) => (
                  <VStack key={sub.id} gap={0.5} width="100%">
                    <List density="compact" hasDividers={false}>
                      {renderSpanRow(sub, isSelected, onInspectPayload)}
                    </List>
                    {sub.children && sub.children.length > 0 && (
                      <VStack paddingInlineStart={4} width="100%">
                        <Collapsible
                          defaultIsOpen
                          chevronPosition="start"
                          trigger={
                            <Text type="supporting" color="secondary">
                              {`Subagent tool calls (${sub.children.length})`}
                            </Text>
                          }
                        >
                          <List density="compact" hasDividers={false}>
                            {sub.children.map((ch) =>
                              renderSpanRow(ch, isSelected, onInspectPayload),
                            )}
                          </List>
                        </Collapsible>
                      </VStack>
                    )}
                  </VStack>
                ))}
              </VStack>
            )}
          </VStack>
        );
      })}
    </VStack>
  );
}
