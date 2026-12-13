import { useEffect, useRef } from "react";
import {
  Badge,
  Card,
  Icon,
  List,
  ListItem,
  ScrollableArea,
  Spinner,
  Text,
  VStack,
  HStack,
} from "@astryxdesign/core";
import { DocumentTextIcon, FolderIcon } from "@heroicons/react/24/outline";
import type { MentionCandidate } from "../types";

function formatFileSize(bytes?: number | null): string | null {
  if (bytes == null || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface MentionMenuProps {
  items: readonly MentionCandidate[];
  activeIndex: number;
  isLoading: boolean;
  query: string;
  onSelect: (item: MentionCandidate) => void;
}

export function MentionMenu({
  items,
  activeIndex,
  isLoading,
  query,
  onSelect,
}: MentionMenuProps) {
  const listContainerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const activeEl = listContainerRef.current?.querySelector?.('[aria-current="true"]');
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, items.length]);

  if (!isLoading && items.length === 0) {
    if (!query) return null;
    return (
      <Card padding={2} elevation="med" width="100%">
        <Text type="supporting" color="secondary">
          {`No files or folders matching "@${query}".`}
        </Text>
      </Card>
    );
  }

  const listEl = (
    <List density="compact" hasDividers={false}>
      {items.map((item, idx) => {
        const sizeText = item.kind === "file" ? formatFileSize(item.size_bytes) : null;
        return (
          <ListItem
            key={`${item.kind}:${item.path}`}
            itemKey={`${item.kind}:${item.path}`}
            isSelected={idx === activeIndex}
            startContent={
              <Icon
                icon={item.kind === "dir" ? FolderIcon : DocumentTextIcon}
                size="sm"
                color="secondary"
              />
            }
            label={item.path}
            endContent={
              <Badge
                label={item.kind === "dir" ? "Folder" : (sizeText ?? "File")}
                variant="neutral"
              />
            }
            onClick={() => onSelect(item)}
          />
        );
      })}
    </List>
  );

  return (
    <Card padding={1.5} elevation="med" width="100%">
      <VStack ref={listContainerRef} gap={1} width="100%">
        <HStack hAlign="between" vAlign="center" paddingInline={2} paddingBlock={1} width="100%">
          <Text type="supporting" weight="semibold" color="secondary">
            Workspace Mentions (@)
          </Text>
          {isLoading && <Spinner size="sm" shade="subtle" aria-hidden="true" />}
        </HStack>
        {items.length > 5 ? (
          <ScrollableArea axis="block" label="Mention candidates" overscroll="contain" height={220}>
            {listEl}
          </ScrollableArea>
        ) : (
          listEl
        )}
      </VStack>
    </Card>
  );
}
