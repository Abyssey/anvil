import { ChatMessage, ChatMessageBubble, ChatToolCalls, Collapsible, Markdown, Text, VStack, Avatar } from "@astryxdesign/core";
import type { ReactNode } from "react";
import { APP_NAME } from "@/shared/constants";
import { MARKDOWN_PLUGINS, STREAMING_MARKDOWN_PLUGINS } from "@/shared/markdown";
import type { GroupedToolBlock } from "../toolCallGrouping";
import { ExplorationGroupView, toChatToolCallItem } from "./ExplorationGroupView";
import { SubagentGroupView } from "./SubagentGroupView";

export interface AssistantTurnMessageProps {
  metadata?: ReactNode;
  thinking: string;
  content: string;
  blocks: readonly GroupedToolBlock[];
  isStreaming: boolean;
  openOverrides: Readonly<Record<string, boolean>>;
  onToggleGroup: (id: string, next: boolean) => void;
}

export function AssistantTurnMessage(p: AssistantTurnMessageProps) {
  const plugins = p.isStreaming ? STREAMING_MARKDOWN_PLUGINS : MARKDOWN_PLUGINS;
  return (
    <ChatMessage sender="assistant" avatar={<Avatar name={APP_NAME} size="sm" />} metadata={p.metadata}>
      {p.thinking && (
        <VStack width="100%">
          <Collapsible
            defaultIsOpen={p.isStreaming}
            trigger={<Text type="label" color="secondary">Thinking</Text>}
          >
            <ChatMessageBubble variant="ghost" width="100%">
              <Markdown contentWidth="46rem" density="compact" isStreaming={p.isStreaming} plugins={plugins}>
                {p.thinking}
              </Markdown>
            </ChatMessageBubble>
          </Collapsible>
        </VStack>
      )}
      {p.blocks.length > 0 && (
        <VStack gap={1} width="100%">
          {p.blocks.map((b, idx) =>
            b.kind === "exploration_group" ? (
              <ExplorationGroupView key={b.id} group={b} isOpen={p.openOverrides[b.id] ?? false} onToggle={p.onToggleGroup} />
            ) : b.kind === "subagent_group" ? (
              <SubagentGroupView key={b.id} group={b} openOverrides={p.openOverrides} onToggle={p.onToggleGroup} />
            ) : (
              <ChatToolCalls key={b.id} calls={[toChatToolCallItem(b.call, idx)]} />
            ),
          )}
        </VStack>
      )}
      {p.content && (
        <ChatMessageBubble variant="ghost" width="100%">
          <Markdown contentWidth="46rem" density="default" isStreaming={p.isStreaming} plugins={plugins}>
            {p.content}
          </Markdown>
        </ChatMessageBubble>
      )}
    </ChatMessage>
  );
}
