import { Button, CodeBlock, Divider, HStack, List, ListItem, Markdown, Text, VStack } from "@astryxdesign/core";
import { MARKDOWN_PLUGINS, STREAMING_MARKDOWN_PLUGINS } from "@/shared/markdown";
import { formatDurationCompact } from "../../trace/toolSummary";
import type { TrailInspectPayload } from "../../trace/types";
import { statusBadge } from "./InspectorPrimitives";

export interface ReasoningDetailProps {
  payload: Extract<TrailInspectPayload, { kind: "reasoning" }>;
  showRawOutput: boolean;
  onToggleRawOutput: () => void;
  onSelectPayload: (taskId: string, payload: TrailInspectPayload) => void;
}

export function ReasoningDetail({
  payload,
  showRawOutput,
  onToggleRawOutput,
  onSelectPayload,
}: ReasoningDetailProps) {
  const called = payload.calledTools ?? [];
  const markdownPlugins = payload.isStreaming ? STREAMING_MARKDOWN_PLUGINS : MARKDOWN_PLUGINS;
  const metaParts: string[] = [`Turn ${payload.turnIndex}`];
  if (payload.stepIndex != null) metaParts.push(`Step ${payload.stepIndex}`);
  if (payload.subagent) metaParts.push(payload.subagent);
  if (payload.durationMs > 0) metaParts.push(formatDurationCompact(payload.durationMs));
  if (payload.inputTokens + payload.outputTokens > 0) {
    metaParts.push(`${payload.inputTokens.toLocaleString()}→${payload.outputTokens.toLocaleString()} tok`);
  }

  return (
    <VStack gap={3} width="100%">
      <Text type="supporting" color="secondary" hasTabularNumbers>
        {metaParts.join(" · ")}
      </Text>

      <Divider />
      <VStack gap={1.5} width="100%">
        <Text type="label" weight="semibold">
          Input Prompt
        </Text>
        <Text type="body" size="sm">
          {payload.userPrompt || "(no prompt)"}
        </Text>
      </VStack>

      <Divider />
      <VStack gap={1.5} width="100%">
        <Text type="label" weight="semibold">
          Reasoning
        </Text>
        {payload.thinking.trim() ? (
          <Markdown
            contentWidth="100%"
            density="compact"
            isStreaming={payload.isStreaming}
            plugins={markdownPlugins}
          >
            {payload.thinking}
          </Markdown>
        ) : (
          <Text type="supporting" color="secondary">
            {payload.isStreaming
              ? "Streaming reasoning tokens..."
              : "(no separate thinking block recorded)"}
          </Text>
        )}
      </VStack>

      <Divider />
      <VStack gap={1.5} width="100%">
        <HStack hAlign="between" vAlign="center" width="100%">
          <Text type="label" weight="semibold">
            Output
          </Text>
          {payload.assistantContent && called.length === 0 && (
            <Button
              label={showRawOutput ? "Rendered" : "Raw markdown"}
              variant="ghost"
              size="sm"
              onClick={onToggleRawOutput}
            />
          )}
        </HStack>
        {called.length > 0 ? (
          <VStack gap={1} width="100%">
            <Text type="supporting" color="secondary">
              {`${called.length} tool calls — select an item to inspect arguments and output.`}
            </Text>
            <List density="compact" hasDividers={false}>
              {called.map((ct, idx) => (
                <ListItem
                  key={ct.id || `${ct.name}-${idx}`}
                  label={ct.name}
                  description={ct.target}
                  onClick={
                    ct.inspect
                      ? () =>
                          onSelectPayload(
                            `drill-${ct.id || idx}`,
                            ct.inspect as TrailInspectPayload,
                          )
                      : undefined
                  }
                  endContent={
                    <HStack gap={1.5} vAlign="center">
                      {ct.durationMs != null && (
                        <Text type="supporting" color="secondary" hasTabularNumbers>
                          {formatDurationCompact(ct.durationMs)}
                        </Text>
                      )}
                      {ct.status !== "success" && statusBadge(ct.status)}
                    </HStack>
                  }
                />
              ))}
            </List>
          </VStack>
        ) : payload.assistantContent.trim() ? (
          showRawOutput ? (
            <CodeBlock
              code={payload.assistantContent}
              language="markdown"
              size="sm"
              isWrapped
              maxHeight={320}
              width="100%"
            />
          ) : (
            <Markdown
              contentWidth="100%"
              density="compact"
              isStreaming={payload.isStreaming}
              plugins={markdownPlugins}
            >
              {payload.assistantContent}
            </Markdown>
          )
        ) : (
          <Text type="supporting" color="secondary">
            {payload.isStreaming
              ? "Selecting next tool calls..."
              : `Called tools: ${payload.toolNames.join(", ") || "(none)"}`}
          </Text>
        )}
      </VStack>
    </VStack>
  );
}
