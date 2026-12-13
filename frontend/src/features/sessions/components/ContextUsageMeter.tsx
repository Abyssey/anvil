import { useState } from "react";
import { Badge, Button, HStack, Popover, ProgressBar, StatusDot, Text, VStack } from "@astryxdesign/core";
import { type ContextUsageSnapshot, formatCompactTokenCount } from "../contextUsage";

export interface ContextUsageMeterProps {
  usage: ContextUsageSnapshot;
  isNarrow: boolean;
  isStreaming: boolean;
  isCompacting: boolean;
  onCompact: () => void;
}

export function ContextUsageMeter({
  usage,
  isNarrow,
  isStreaming,
  isCompacting,
  onCompact,
}: ContextUsageMeterProps) {
  const [isOpen, setIsOpen] = useState(false);

  const dotVariant =
    usage.status === "error" ? "error" : usage.status === "warning" ? "warning" : "neutral";
  const barVariant =
    usage.status === "error" ? "error" : usage.status === "warning" ? "warning" : "accent";
  const triggerLabel = isNarrow ? `${usage.percent}%` : `Context ${usage.percent}%`;

  const popoverBody = (
    <VStack gap={2} width="100%">
      <HStack hAlign="between" vAlign="center" gap={2} width="100%">
        <Text type="label" weight="semibold">
          Context Window
        </Text>
        <Badge
          label={usage.source === "exact" ? "Measured" : "Estimated"}
          variant={usage.source === "exact" ? "blue" : "neutral"}
        />
      </HStack>
      <ProgressBar
        label="Context window usage"
        value={usage.usedTokens}
        max={usage.limitTokens}
        variant={barVariant}
        hasValueLabel
        formatValueLabel={() => `${usage.percent}%`}
      />
      <Text type="supporting" color="secondary" hasTabularNumbers>
        {`${formatCompactTokenCount(usage.usedTokens)} / ${formatCompactTokenCount(usage.limitTokens)} tokens`}
      </Text>
      {usage.lastCompaction && (
        <Text type="supporting" color="secondary" hasTabularNumbers>
          {`Last compact: ${formatCompactTokenCount(usage.lastCompaction.before_tokens)} → ${formatCompactTokenCount(usage.lastCompaction.after_tokens)} (${usage.lastCompaction.compacted_messages} msgs)`}
        </Text>
      )}
      <Button
        label={isCompacting ? "Compacting..." : "Compact (/compact)"}
        size="sm"
        variant="secondary"
        isLoading={isCompacting}
        isDisabled={isStreaming || isCompacting || !usage.hasCompactableHistory}
        onClick={() => {
          setIsOpen(false);
          onCompact();
        }}
      />
    </VStack>
  );

  return (
    <Popover
      placement="above"
      alignment="end"
      width={280}
      padding={3}
      isOpen={isOpen}
      onOpenChange={setIsOpen}
      hasAutoFocus={false}
      label="Context window usage"
      content={popoverBody}
    >
      <Button
        label={triggerLabel}
        size="sm"
        variant="ghost"
        icon={<StatusDot variant={dotVariant} label={`Context usage ${usage.percent}%`} />}
        tooltip={`Context usage: ${formatCompactTokenCount(usage.usedTokens)} / ${formatCompactTokenCount(usage.limitTokens)} tokens (${usage.percent}%)`}
      />
    </Popover>
  );
}
