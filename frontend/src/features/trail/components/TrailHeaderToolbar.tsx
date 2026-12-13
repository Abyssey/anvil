import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { Section } from "@astryxdesign/core/Section";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { HStack, StackItem } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { DocumentTextIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import { formatDurationCompact } from "../trace/toolSummary";
import type { TrailInspectPayload, WaterfallFilter, WaterfallSpanNode } from "../trace/types";
import type { TrailInspectorSelection } from "./inspector/InspectorPrimitives";

export type TurnScope = "all" | "latest";

export interface TrailHeaderToolbarProps {
  isStreaming: boolean;
  hasPendingInterrupt: boolean;
  hasActivity: boolean;
  headline: string;
  turnCount: number;
  modelSteps: number;
  totalDurationMs: number;
  inputTokens: number;
  outputTokens: number;
  contextPct: number;
  subagentRuns: number;
  guardrailBlocks: number;
  bottleneckSpan: WaterfallSpanNode | null;
  onInspectSpan: (taskId: string, payload: TrailInspectPayload) => void;
  effectiveScope: TurnScope;
  onScopeChange: (s: TurnScope) => void;
  spanFilter: WaterfallFilter;
  onSpanFilterChange: (f: WaterfallFilter) => void;
  inspectorSelection: TrailInspectorSelection | null;
  onToggleInspectorMode: (m: "prompt" | "issues") => void;
  issueCount: number;
}

export function TrailHeaderToolbar(p: TrailHeaderToolbarProps) {
  const totalTokens = p.inputTokens + p.outputTokens;
  const metaParts: string[] = [];
  if (p.hasActivity) {
    metaParts.push(`${p.turnCount}t · ${p.modelSteps} ${p.modelSteps === 1 ? "step" : "steps"}`);
    if (p.totalDurationMs > 0) metaParts.push(formatDurationCompact(p.totalDurationMs));
    if (totalTokens > 0) {
      metaParts.push(`${p.inputTokens.toLocaleString()}→${p.outputTokens.toLocaleString()} tok`);
    }
    if (p.contextPct > 0) metaParts.push(`Context ${p.contextPct}%`);
    if (p.subagentRuns > 0) {
      metaParts.push(`${p.subagentRuns} ${p.subagentRuns === 1 ? "subagent" : "subagents"}`);
    }
    if (p.guardrailBlocks > 0) metaParts.push(`${p.guardrailBlocks} blocked`);
  }

  return (
    <Section variant="transparent" dividers={["bottom"]} paddingInline={3} paddingBlock={1.5}>
      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
        <StackItem size="fill">
          <HStack gap={2} wrap="wrap" vAlign="center">
            <StatusDot
              variant={
                p.isStreaming
                  ? "accent"
                  : p.hasPendingInterrupt
                    ? "warning"
                    : p.issueCount > 0
                      ? "error"
                      : "neutral"
              }
              label={
                p.isStreaming
                  ? "Running"
                  : p.hasPendingInterrupt
                    ? "Approval needed"
                    : p.issueCount > 0
                      ? "Issues"
                      : "Idle"
              }
              isPulsing={p.isStreaming}
            />
            <Text type="label" weight="semibold" maxLines={1}>
              {p.headline}
            </Text>
            {metaParts.length > 0 && (
              <Text type="supporting" color="secondary" hasTabularNumbers>
                {metaParts.join(" · ")}
              </Text>
            )}
            {p.bottleneckSpan && (p.bottleneckSpan.durationMs ?? 0) > 0 && (
              <Button
                label={`Slowest: ${p.bottleneckSpan.label} (${formatDurationCompact(p.bottleneckSpan.durationMs ?? 0)})`}
                variant="ghost"
                size="sm"
                onClick={() => p.onInspectSpan(p.bottleneckSpan!.id, p.bottleneckSpan!.inspect)}
              />
            )}
          </HStack>
        </StackItem>
        <StackItem size="static">
          <HStack gap={1.5} vAlign="center" wrap="wrap">
            {p.turnCount > 1 && (
              <SegmentedControl
                label="Turn scope"
                size="sm"
                value={p.effectiveScope}
                onChange={(v) => p.onScopeChange(v as TurnScope)}
              >
                <SegmentedControlItem value="all" label="All" />
                <SegmentedControlItem value="latest" label="Latest" />
              </SegmentedControl>
            )}
            <SegmentedControl
              label="Span filter"
              size="sm"
              value={p.spanFilter}
              onChange={(v) => p.onSpanFilterChange(v as WaterfallFilter)}
            >
              <SegmentedControlItem value="all" label="All" />
              <SegmentedControlItem value="tools" label="Tools" />
              <SegmentedControlItem value="subagents" label="Subagents" />
              <SegmentedControlItem value="errors" label="Issues" />
            </SegmentedControl>
            {p.issueCount > 0 && (
              <Button
                label="Inspect issues"
                size="sm"
                icon={<Icon icon={ExclamationTriangleIcon} size="sm" />}
                variant={p.inspectorSelection?.mode === "issues" ? "secondary" : "ghost"}
                endContent={<Badge label={String(p.issueCount)} variant="red" />}
                onClick={() => p.onToggleInspectorMode("issues")}
              />
            )}
            <Button
              label="Prompt"
              size="sm"
              icon={<Icon icon={DocumentTextIcon} size="sm" />}
              variant={p.inspectorSelection?.mode === "prompt" ? "secondary" : "ghost"}
              onClick={() => p.onToggleInspectorMode("prompt")}
            />
          </HStack>
        </StackItem>
      </HStack>
    </Section>
  );
}
