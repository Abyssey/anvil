import { useEffect, useRef } from "react";
import {
  Badge,
  Card,
  HStack,
  Kbd,
  List,
  ListItem,
  ScrollableArea,
  Text,
  VStack,
} from "@astryxdesign/core";
import type { SlashCommandItem } from "../slashCommands";

export interface SlashCommandMenuProps {
  items: readonly SlashCommandItem[];
  activeIndex: number;
  onSelect: (item: SlashCommandItem) => void;
}

export function SlashCommandMenu({ items, activeIndex, onSelect }: SlashCommandMenuProps) {
  const listContainerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const activeEl = listContainerRef.current?.querySelector?.('[aria-current="true"]');
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, items.length]);

  if (items.length === 0) return null;

  const listEl = (
    <List density="compact" hasDividers={false}>
      {items.map((item, idx) => (
        <ListItem
          key={item.command}
          label={item.argsHint ? `${item.command} ${item.argsHint}` : item.command}
          description={item.description}
          isSelected={idx === activeIndex}
          endContent={
            <Badge
              label={item.kind === "command" ? "Command" : "Skill"}
              variant={item.kind === "command" ? "neutral" : "info"}
            />
          }
          onClick={() => onSelect(item)}
        />
      ))}
    </List>
  );

  return (
    <Card padding={1.5} elevation="med" width="100%">
      <VStack ref={listContainerRef} gap={1} width="100%">
        <HStack hAlign="between" vAlign="center" paddingInline={2} paddingBlock={1} width="100%">
          <Text type="supporting" weight="semibold" color="secondary">
            Slash Commands
          </Text>
          <HStack gap={1} vAlign="center">
            <Kbd keys="↑↓" />
            <Kbd keys="Tab" />
            <Kbd keys="Enter" />
          </HStack>
        </HStack>
        {items.length > 5 ? (
          <ScrollableArea axis="block" label="Slash commands" overscroll="contain" height={240}>
            {listEl}
          </ScrollableArea>
        ) : (
          listEl
        )}
      </VStack>
    </Card>
  );
}
