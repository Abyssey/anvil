import { memo, useEffect, useMemo, useState } from "react";
import { Text } from "@astryxdesign/core";
import { useSessionsStore } from "../store";
import { formatWorkingDuration, groupToolCalls } from "../toolCallGrouping";
import { AssistantTurnMessage } from "./AssistantTurnMessage";

export interface StreamingTurnTailProps {
  sessionKey: string;
  openOverrides: Readonly<Record<string, boolean>>;
  onToggleGroup: (id: string, next: boolean) => void;
  onContentGrowth: () => void;
}

export const StreamingTurnTail = memo(function StreamingTurnTail({
  sessionKey,
  openOverrides,
  onToggleGroup,
  onContentGrowth,
}: StreamingTurnTailProps) {
  const streamingAssistant = useSessionsStore((s) => s.streamingAssistant);
  const isStreaming = useSessionsStore((s) => s.isStreaming);
  const [liveNowMs, setLiveNowMs] = useState(() => Date.now());
  const startedAtMs = streamingAssistant?.startedAtMs ?? null;

  useEffect(() => {
    if (!isStreaming || startedAtMs === null) return;
    setLiveNowMs(Date.now());
    const id = window.setInterval(() => setLiveNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isStreaming, startedAtMs]);

  const toolCalls = streamingAssistant?.toolCalls;
  const textSplitIndices = streamingAssistant?.textSplitAfterIndices;
  const hasTrailingText = Boolean(streamingAssistant?.hasTrailingAssistantText);
  const contentLen = streamingAssistant?.content.length ?? 0;
  const thinkingLen = streamingAssistant?.thinking.length ?? 0;

  useEffect(() => {
    if (streamingAssistant) onContentGrowth();
  }, [streamingAssistant, contentLen, thinkingLen, toolCalls, onContentGrowth]);

  const streamingBlocks = useMemo(() => {
    if (!toolCalls) return [];
    return groupToolCalls(toolCalls, {
      isStreaming,
      hasAssistantTextStarted: hasTrailingText,
      groupKeyPrefix: `${sessionKey}:stream`,
      textSplitIndices,
    });
  }, [toolCalls, isStreaming, hasTrailingText, sessionKey, textSplitIndices]);

  if (!streamingAssistant) return null;

  const liveLabel =
    isStreaming && startedAtMs !== null
      ? formatWorkingDuration(Math.max(0, liveNowMs - startedAtMs))
      : null;

  return (
    <AssistantTurnMessage
      metadata={
        liveLabel ? (
          <Text type="supporting" color="secondary" hasTabularNumbers>
            {liveLabel}
          </Text>
        ) : undefined
      }
      thinking={streamingAssistant.thinking}
      content={streamingAssistant.content}
      blocks={streamingBlocks}
      isStreaming
      openOverrides={openOverrides}
      onToggleGroup={onToggleGroup}
    />
  );
});
