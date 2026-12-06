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
import type { TrailInspectorSelection } from "./inspector/InspectorPrimitives";

export type TrailSubView = "pipeline" | "timeline";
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
  subagentRuns: number;
  guardrailBlocks: number;
  effectiveScope: TurnScope;
  onScopeChange: (s: TurnScope) => void;
  inspectorSelection: TrailInspectorSelection | null;
  onToggleInspectorMode: (m: "prompt" | "issues") => void;
  issueCount: number;
  subView: TrailSubView;
  onSubViewChange: (v: TrailSubView) => void;
}

export function TrailHeaderToolbar(p: TrailHeaderToolbarProps) {
  const totalTokens = p.inputTokens + p.outputTokens;
  return (
    <Section variant="transparent" dividers={["bottom"]} paddingInline={3} paddingBlock={1.5}>
      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
        <StackItem size="fill">
          <HStack gap={1.5} wrap="wrap" vAlign="center">
            <StatusDot
              variant={p.isStreaming ? "accent" : p.hasPendingInterrupt ? "warning" : "neutral"}
              label={p.isStreaming ? "실행 중" : p.hasPendingInterrupt ? "승인 대기" : "대기"}
              isPulsing={p.isStreaming}
            />
            <Text type="label" weight="semibold" maxLines={1}>{p.headline}</Text>
            {p.hasActivity && (
              <>
                <Text type="supporting" color="secondary" hasTabularNumbers>
                  {`${p.turnCount}턴 · ${p.modelSteps}스텝`}
                </Text>
                {p.totalDurationMs > 0 && (
                  <Text type="supporting" color="secondary" hasTabularNumbers>
                    {formatDurationCompact(p.totalDurationMs)}
                  </Text>
                )}
                {totalTokens > 0 && (
                  <Text type="supporting" color="secondary" hasTabularNumbers>
                    {`${p.inputTokens.toLocaleString()} in / ${p.outputTokens.toLocaleString()} out tok`}
                  </Text>
                )}
                {p.subagentRuns > 0 && (
                  <Badge label={`서브에이전트 ${p.subagentRuns}`} variant="purple" />
                )}
                {p.guardrailBlocks > 0 && (
                  <Badge label={`가드 차단 ${p.guardrailBlocks}`} variant="warning" />
                )}
              </>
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
                <SegmentedControlItem value="all" label="전체" />
                <SegmentedControlItem value="latest" label="최근 턴" />
              </SegmentedControl>
            )}
            {p.issueCount > 0 && (
              <Button
                label="Inspect Issues"
                size="sm"
                icon={<Icon icon={ExclamationTriangleIcon} size="sm" />}
                variant={p.inspectorSelection?.mode === "issues" ? "secondary" : "ghost"}
                endContent={<Badge label={String(p.issueCount)} variant="error" />}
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
            <SegmentedControl
              label="Trail view mode"
              size="sm"
              value={p.subView}
              onChange={(v) => p.onSubViewChange(v as TrailSubView)}
            >
              <SegmentedControlItem value="pipeline" label="Pipeline" />
              <SegmentedControlItem value="timeline" label="Timeline" />
            </SegmentedControl>
          </HStack>
        </StackItem>
      </HStack>
    </Section>
  );
}
