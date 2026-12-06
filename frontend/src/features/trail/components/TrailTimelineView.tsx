import { Fragment } from "react";
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  HStack,
  Icon,
  List,
  ListItem,
  Section,
  StatusDot,
  Text,
  VStack,
} from "@astryxdesign/core";
import { Heading } from "@astryxdesign/core/Heading";
import { SparklesIcon } from "@heroicons/react/24/outline";
import {
  toGuardrailInspectPayload,
  toReasoningInspectPayload,
  toSubagentInspectPayload,
  toToolInspectPayload,
} from "../trace/sessionTrace";
import { formatDurationCompact, summarizeToolTarget } from "../trace/toolSummary";
import type { TrailInspectPayload, TurnTraceItem } from "../trace/types";
import type { TrailInspectorSelection } from "./inspector/InspectorPrimitives";

const STATUS_BADGE: Record<string, "success" | "warning" | "error" | "info" | "neutral"> = {
  success: "success",
  error: "error",
  running: "info",
  cancelled: "warning",
};

function ToolBadges({ durationMs, status }: { durationMs?: number | null; status: string }) {
  return (
    <HStack gap={1} vAlign="center">
      {durationMs != null && <Badge label={formatDurationCompact(durationMs)} variant="neutral" />}
      <Badge label={status} variant={STATUS_BADGE[status] ?? "neutral"} />
    </HStack>
  );
}

export interface TrailTimelineViewProps {
  turns: readonly TurnTraceItem[];
  workspacePath: string;
  inspectorSelection: TrailInspectorSelection | null;
  onInspectPayload: (taskId: string, payload: TrailInspectPayload) => void;
  onInspectPromptTurn: (turnIndex: number) => void;
}

export function TrailTimelineView({
  turns,
  workspacePath,
  inspectorSelection,
  onInspectPayload,
  onInspectPromptTurn,
}: TrailTimelineViewProps) {
  const isTaskSelected = (id: string): boolean =>
    inspectorSelection?.mode === "task" && inspectorSelection.taskId === id;

  if (turns.length === 0) {
    return (
      <EmptyState
        isCompact
        icon={<Icon icon={SparklesIcon} size="md" color="secondary" />}
        title="아직 실행 기록이 없습니다"
        description="메시지를 입력하면 각 턴의 추론 스텝, 도구 입출력, 안전 가드 내역이 시간순으로 기록됩니다."
      />
    );
  }

  return (
    <VStack gap={3} width="100%">
      {turns.map((turn) => (
        <Section key={turn.assistantMessageId} variant="section" padding={3}>
          <VStack gap={2} width="100%">
            <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
              <HStack gap={1.5} vAlign="center">
                {turn.isStreaming && <StatusDot variant="accent" label="실행 중" isPulsing />}
                <Heading level={4}>{`Turn ${turn.turnIndex}`}</Heading>
                <Badge label={formatDurationCompact(turn.durationMs)} variant="neutral" />
              </HStack>
              <HStack gap={1} vAlign="center" wrap="wrap">
                {turn.inputTokens + turn.outputTokens > 0 && (
                  <Badge
                    label={`${turn.inputTokens.toLocaleString()} in / ${turn.outputTokens.toLocaleString()} out`}
                    variant="info"
                  />
                )}
                {turn.verificationStamp === "passed" && <Badge label="Verified" variant="success" />}
                {turn.verificationStamp === "failed" && <Badge label="Checks failed" variant="error" />}
                <Button
                  label="프롬프트 보기"
                  variant="ghost"
                  size="sm"
                  onClick={() => onInspectPromptTurn(turn.turnIndex)}
                />
              </HStack>
            </HStack>

            {turn.userPrompt && (
              <Text type="supporting" color="secondary" maxLines={2}>
                {turn.userPrompt}
              </Text>
            )}

            {turn.guardrails.map((g, idx) => (
              <Banner
                key={`${turn.turnIndex}-guard-${idx}`}
                status="warning"
                collapsible={false}
                title={`${g.kind} intercepted ${g.toolName}`}
                description={g.reason}
                endContent={
                  <Button
                    label="상세 보기"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      onInspectPayload(
                        `tl-guard-${turn.turnIndex}-${idx}`,
                        toGuardrailInspectPayload(g, turn.turnIndex, workspacePath),
                      )
                    }
                  />
                }
              />
            ))}

            {turn.steps.length > 0 && (
              <VStack gap={1} width="100%">
                <Text type="label" weight="semibold">
                  Model Inference Steps
                </Text>
                <List density="compact" hasDividers={false}>
                  {turn.steps.map((step) => {
                    const stepId = `tl-step-${turn.turnIndex}-${step.step_index}`;
                    return (
                      <ListItem
                        key={`${turn.turnIndex}-step-${step.step_index}`}
                        label={`${step.subagent ? `[${step.subagent}] ` : ""}Step ${step.step_index} → ${
                          step.tool_names.length > 0 ? step.tool_names.join(", ") : "final response"
                        }`}
                        description={
                          step.input_tokens + step.output_tokens > 0
                            ? `${step.input_tokens} in / ${step.output_tokens} out tok`
                            : undefined
                        }
                        isSelected={isTaskSelected(stepId)}
                        onClick={() =>
                          onInspectPayload(
                            stepId,
                            toReasoningInspectPayload(turn, step, [], workspacePath),
                          )
                        }
                        endContent={
                          <HStack gap={1} vAlign="center">
                            {step.has_thinking && <Badge label="think" variant="purple" />}
                            <Badge label={formatDurationCompact(step.duration_ms)} variant="neutral" />
                          </HStack>
                        }
                      />
                    );
                  })}
                </List>
              </VStack>
            )}

            {turn.rootTools.length > 0 && (
              <VStack gap={1} width="100%">
                <Text type="label" weight="semibold">
                  Tool & Subagent Execution
                </Text>
                <List density="compact" hasDividers={false}>
                  {turn.rootTools.map((node, rIdx) => {
                    const rootId = `tl-root-${turn.turnIndex}-${node.record.id || rIdx}`;
                    return (
                      <Fragment key={node.record.id || `${node.record.name}-${node.targetSummary}`}>
                        <ListItem
                          label={node.record.name}
                          description={node.targetSummary}
                          isSelected={isTaskSelected(rootId)}
                          onClick={() =>
                            onInspectPayload(
                              rootId,
                              node.record.name === "task"
                                ? toSubagentInspectPayload(node, turn.turnIndex, workspacePath)
                                : toToolInspectPayload(node.record, workspacePath, turn.turnIndex),
                            )
                          }
                          endContent={
                            <ToolBadges
                              durationMs={node.record.duration_ms}
                              status={node.record.status}
                            />
                          }
                        />
                        {node.children.map((child) => {
                          const childId = `tl-child-${turn.turnIndex}-${child.id}`;
                          return (
                            <ListItem
                              key={child.id}
                              label={`↳ ${child.subagent ?? "subagent"}: ${child.name}`}
                              description={summarizeToolTarget(child, workspacePath)}
                              isSelected={isTaskSelected(childId)}
                              onClick={() =>
                                onInspectPayload(
                                  childId,
                                  toToolInspectPayload(child, workspacePath, turn.turnIndex),
                                )
                              }
                              endContent={
                                <ToolBadges durationMs={child.duration_ms} status={child.status} />
                              }
                            />
                          );
                        })}
                      </Fragment>
                    );
                  })}
                </List>
              </VStack>
            )}
          </VStack>
        </Section>
      ))}
    </VStack>
  );
}
