import { memo, useEffect, useRef, useState } from "react";
import {
  Badge,
  Banner,
  Card,
  Collapsible,
  HStack,
  IconButton,
  Markdown,
  ScrollableArea,
  Spinner,
  StackItem,
  StatusDot,
  Text,
  VStack,
} from "@astryxdesign/core";
import { CheckIcon, ClipboardDocumentIcon, StopIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { MARKDOWN_PLUGINS, STREAMING_MARKDOWN_PLUGINS } from "@/shared/markdown";
import { renderCompactIcon } from "@/shared/ui";
import { useBtwStore } from "../btwStore";
import { useSessionsStore } from "../store";

export interface BtwSideCardProps {
  onStopBtw: (sessionId: string) => void;
  onDismissBtw: (sessionId: string) => void;
}

export const BtwSideCard = memo(function BtwSideCard({
  onStopBtw,
  onDismissBtw,
}: BtwSideCardProps) {
  const sessionId = useSessionsStore((s) => s.activeSession?.id ?? "");
  const btw = useBtwStore((s) => (sessionId ? s.btwBySession[sessionId] ?? null : null));
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  if (!btw) return null;

  const plugins = btw.isStreaming ? STREAMING_MARKDOWN_PLUGINS : MARKDOWN_PLUGINS;

  const handleCopy = () => {
    if (!btw.answer || typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(btw.answer).then(() => {
      setCopied(true);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const bodyNode = (
    <VStack gap={2} width="100%">
      {btw.thinking && (
        <Collapsible
          defaultIsOpen={false}
          trigger={
            <Text type="supporting" color="secondary">
              Thinking (side question)
            </Text>
          }
        >
          <Markdown contentWidth="100%" density="compact" isStreaming={btw.isStreaming} plugins={plugins}>
            {btw.thinking}
          </Markdown>
        </Collapsible>
      )}
      {btw.answer ? (
        <Markdown contentWidth="100%" density="compact" isStreaming={btw.isStreaming} plugins={plugins}>
          {btw.answer}
        </Markdown>
      ) : btw.isStreaming ? (
        <HStack gap={1.5} vAlign="center" role="status">
          <Spinner size="sm" shade="subtle" aria-hidden="true" />
          <Text type="supporting" color="secondary">
            Answering using current conversation context...
          </Text>
        </HStack>
      ) : null}
    </VStack>
  );

  return (
    <Card variant="muted" padding={2} width="100%">
      <VStack gap={2} width="100%">
        <HStack hAlign="between" vAlign="center" gap={2} width="100%">
          <StackItem size="fill">
            <HStack gap={1.5} vAlign="center" width="100%">
              <Badge label="/btw" variant="blue" />
              {btw.isStreaming && (
                <StatusDot variant="accent" label="Answering side question" isPulsing />
              )}
              <Text type="label" weight="semibold" maxLines={1}>
                {btw.question}
              </Text>
            </HStack>
          </StackItem>
          <StackItem size="static">
            <HStack gap={1} vAlign="center">
              {btw.isStreaming && (
                <IconButton
                  label="Stop btw answer"
                  tooltip="Stop"
                  variant="ghost"
                  size="sm"
                  icon={renderCompactIcon(StopIcon)}
                  onClick={() => onStopBtw(btw.sessionId)}
                />
              )}
              {btw.answer && (
                <IconButton
                  label="Copy btw answer"
                  tooltip={copied ? "Copied" : "Copy answer"}
                  variant="ghost"
                  size="sm"
                  icon={renderCompactIcon(copied ? CheckIcon : ClipboardDocumentIcon)}
                  onClick={handleCopy}
                />
              )}
              <IconButton
                label="Dismiss btw card"
                tooltip="Dismiss (not saved to conversation history)"
                variant="ghost"
                size="sm"
                icon={renderCompactIcon(XMarkIcon)}
                onClick={() => onDismissBtw(btw.sessionId)}
              />
            </HStack>
          </StackItem>
        </HStack>

        {btw.error && (
          <Banner status="error" collapsible={false} title="/btw error" description={btw.error} />
        )}

        {btw.answer.length > 480 ? (
          <ScrollableArea axis="block" height={220} overscroll="contain" label="Side question response">
            {bodyNode}
          </ScrollableArea>
        ) : (
          bodyNode
        )}
      </VStack>
    </Card>
  );
});
