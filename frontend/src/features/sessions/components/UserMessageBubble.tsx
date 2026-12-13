import { useState } from "react";
import {
  ChatMessage,
  ChatMessageBubble,
  HStack,
  Icon,
  Lightbox,
  Markdown,
  Thumbnail,
  Token,
  VStack,
} from "@astryxdesign/core";
import { DocumentTextIcon } from "@heroicons/react/24/outline";
import { MARKDOWN_PLUGINS } from "@/shared/markdown";
import type { ChatMessage as ChatMessageRecord, MessageAttachment } from "../types";

export interface UserMessageBubbleProps {
  message: ChatMessageRecord;
  onOpenMentionedFile?: (relPath: string) => void;
}

function isTextAttachment(att: MessageAttachment): boolean {
  return att.kind === "text" || (!att.kind && att.mime_type.startsWith("text/"));
}

export function UserMessageBubble({ message, onOpenMentionedFile }: UserMessageBubbleProps) {
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const attachments = message.attachments ?? [];
  const imageAttachments = attachments.filter((a) => !isTextAttachment(a));
  const textAttachments = attachments.filter(isTextAttachment);
  const mentions = message.mentioned_paths ?? [];
  const hasText = Boolean(message.content.trim());

  const media = imageAttachments.map((att) => ({
    src: att.url,
    alt: att.filename,
    type: "image" as const,
  }));

  return (
    <>
      <ChatMessage sender="user">
        <ChatMessageBubble>
          <VStack gap={2} width="100%">
            {hasText && (
              <Markdown contentWidth="100%" density="compact" plugins={MARKDOWN_PLUGINS}>
                {message.content}
              </Markdown>
            )}
            {imageAttachments.length > 0 && (
              <HStack gap={1.5} vAlign="center" wrap="wrap" width="100%">
                {imageAttachments.map((att, idx) => (
                  <Thumbnail
                    key={att.id}
                    src={att.url}
                    alt={att.filename}
                    label={att.filename}
                    onClick={() => setLightboxIdx(idx)}
                  />
                ))}
              </HStack>
            )}
            {(textAttachments.length > 0 || mentions.length > 0) && (
              <HStack gap={1} vAlign="center" wrap="wrap" width="100%">
                {textAttachments.map((att) => (
                  <Token
                    key={att.id}
                    size="sm"
                    label={att.filename}
                    icon={<Icon icon={DocumentTextIcon} size="sm" />}
                  />
                ))}
                {mentions.map((relPath) => (
                  <Token
                    key={relPath}
                    size="sm"
                    label={`@${relPath}`}
                    icon={<Icon icon={DocumentTextIcon} size="sm" />}
                    onClick={
                      onOpenMentionedFile ? () => onOpenMentionedFile(relPath) : undefined
                    }
                  />
                ))}
              </HStack>
            )}
          </VStack>
        </ChatMessageBubble>
      </ChatMessage>
      {media.length > 0 && (
        <Lightbox
          isOpen={lightboxIdx !== null}
          onOpenChange={(open) => {
            if (!open) setLightboxIdx(null);
          }}
          media={media}
          index={lightboxIdx ?? 0}
          onIndexChange={setLightboxIdx}
          hasZoom
        />
      )}
    </>
  );
}
