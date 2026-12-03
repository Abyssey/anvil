import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Section } from "@astryxdesign/core/Section";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { HStack, StackItem } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import {
  ArrowsPointingInIcon, DocumentTextIcon, ExclamationTriangleIcon,
  MagnifyingGlassMinusIcon, MagnifyingGlassPlusIcon, MapIcon, ViewfinderCircleIcon,
} from "@heroicons/react/24/outline";
import { formatDurationCompact } from "../trace/toolSummary";
import type { TrailInspectorSelection } from "./inspector/shared";

export type TrailSubView = "pipeline" | "timeline";
export type TurnScope = "all" | "latest";

export interface TrailHeaderToolbarProps {
  embeddedInSplit: boolean;
  isStreaming: boolean;
  hasPendingInterrupt: boolean;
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
  autoFollow: boolean;
  onToggleAutoFollow: () => void;
  onFocusActive: () => void;
  onZoomOut: () => void;
  zoomPct: number;
  onZoomIn: () => void;
  onFit: () => void;
  showMinimap: boolean;
  onToggleMinimap: () => void;
  unfoldAll: boolean;
  onToggleUnfoldAll: () => void;
}

export function TrailHeaderToolbar(p: TrailHeaderToolbarProps) {
  const totalTokens = p.inputTokens + p.outputTokens;
  return (
    <Section variant="section" dividers={["bottom"]} paddingInline={3} paddingBlock={2}>
      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
        <StackItem size="fill">
          <HStack gap={1.5} wrap="wrap" vAlign="center">
            <StatusDot
              variant={p.isStreaming ? "accent" : p.hasPendingInterrupt ? "warning" : "neutral"}
              label={p.isStreaming ? "실행 중" : p.hasPendingInterrupt ? "승인 대기" : "대기"}
              isPulsing={p.isStreaming}
            />
            <Text type="label" weight="semibold" maxLines={1}>{p.headline}</Text>
            <Badge label={`${p.turnCount}턴 · ${p.modelSteps}스텝`} variant="neutral" />
            {!p.embeddedInSplit && p.totalDurationMs > 0 && <Badge label={formatDurationCompact(p.totalDurationMs)} variant="neutral" />}
            {!p.embeddedInSplit && totalTokens > 0 && (
              <Badge label={`${p.inputTokens.toLocaleString()} in / ${p.outputTokens.toLocaleString()} out tok`} variant="info" />
            )}
            {p.subagentRuns > 0 && <Badge label={`서브에이전트 ${p.subagentRuns}`} variant="purple" />}
            {p.guardrailBlocks > 0 && <Badge label={`가드 차단 ${p.guardrailBlocks}`} variant="warning" />}
          </HStack>
        </StackItem>
        <StackItem size="static">
          <HStack gap={1.5} vAlign="center" wrap="wrap">
            {p.turnCount > 1 && (
              <SegmentedControl label="Turn scope" size="sm" value={p.effectiveScope} onChange={(v) => p.onScopeChange(v as TurnScope)}>
                <SegmentedControlItem value="all" label="전체" />
                <SegmentedControlItem value="latest" label="최근 턴" />
              </SegmentedControl>
            )}
            <Button
              label="Prompt" size="sm" icon={<Icon icon={DocumentTextIcon} size="sm" />}
              variant={p.inspectorSelection?.mode === "prompt" ? "primary" : "secondary"}
              onClick={() => p.onToggleInspectorMode("prompt")}
            />
            {p.issueCount > 0 && (
              <Button
                label="Inspect Issues" size="sm" icon={<Icon icon={ExclamationTriangleIcon} size="sm" />}
                variant={p.inspectorSelection?.mode === "issues" ? "primary" : "secondary"}
                endContent={<Badge label={String(p.issueCount)} variant="error" />}
                onClick={() => p.onToggleInspectorMode("issues")}
              />
            )}
            <SegmentedControl label="Trail view mode" size="sm" value={p.subView} onChange={(v) => p.onSubViewChange(v as TrailSubView)}>
              <SegmentedControlItem value="pipeline" label="Pipeline" />
              <SegmentedControlItem value="timeline" label="Timeline" />
            </SegmentedControl>
            {p.subView === "pipeline" && (
              <HStack gap={1} vAlign="center">
                <Button
                  label={p.autoFollow ? (p.embeddedInSplit ? "자동 추적" : "실시간 추적 ON") : (p.embeddedInSplit ? "화면 고정" : "화면 고정됨")}
                  tooltip={p.autoFollow ? "새 활성 노드로 자동 이동 중 (드래그·줌 시 자동 고정)" : "클릭하여 실시간 활성 노드 자동 추적 재개"}
                  variant={p.autoFollow ? "primary" : "secondary"} size="sm" onClick={p.onToggleAutoFollow}
                />
                <IconButton label="Focus active step" tooltip="현재 실행/최신 노드로 이동" variant="ghost" size="sm" icon={<Icon icon={ViewfinderCircleIcon} size="sm" />} onClick={p.onFocusActive} />
                <IconButton label="Zoom out" tooltip="축소" variant="ghost" size="sm" icon={<Icon icon={MagnifyingGlassMinusIcon} size="sm" />} onClick={p.onZoomOut} />
                <Badge label={`${p.zoomPct}%`} variant="neutral" />
                <IconButton label="Zoom in" tooltip="확대" variant="ghost" size="sm" icon={<Icon icon={MagnifyingGlassPlusIcon} size="sm" />} onClick={p.onZoomIn} />
                <IconButton label="Fit pipeline" tooltip="전체 화면 맞춤" variant="ghost" size="sm" icon={<Icon icon={ArrowsPointingInIcon} size="sm" />} onClick={p.onFit} />
                {!p.embeddedInSplit && (
                  <IconButton label="Toggle minimap" tooltip={p.showMinimap ? "미니맵 숨기기" : "미니맵 보기"} variant={p.showMinimap ? "secondary" : "ghost"} size="sm" icon={<Icon icon={MapIcon} size="sm" />} onClick={p.onToggleMinimap} />
                )}
                <Button label={p.unfoldAll ? (p.embeddedInSplit ? "접기" : "모두 접기") : (p.embeddedInSplit ? "펼치기" : "모두 펼치기")} variant="secondary" size="sm" onClick={p.onToggleUnfoldAll} />
              </HStack>
            )}
          </HStack>
        </StackItem>
      </HStack>
    </Section>
  );
}
