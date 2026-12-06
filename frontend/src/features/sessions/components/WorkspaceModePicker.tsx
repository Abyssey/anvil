import { HStack, SegmentedControl, SegmentedControlItem, StackItem, Text } from "@astryxdesign/core";
import type { WorkspaceKind } from "../types";

export interface WorkspaceModePickerProps {
  value: WorkspaceKind;
  isBusy?: boolean;
  onChange: (next: WorkspaceKind) => void;
}

export function WorkspaceModePicker({ value, isBusy = false, onChange }: WorkspaceModePickerProps) {
  return (
    <HStack gap={2} hAlign="between" vAlign="center" width="100%" wrap="wrap">
      <StackItem size="static">
        <Text type="supporting" color="secondary">
          Workspace isolation
        </Text>
      </StackItem>
      <StackItem size="static">
        <SegmentedControl
          label="Session workspace mode"
          size="sm"
          value={value}
          isDisabled={isBusy}
          onChange={(next) => {
            if (next === "local" || next === "worktree") onChange(next);
          }}
        >
          <SegmentedControlItem value="local" label="Local" />
          <SegmentedControlItem value="worktree" label="Worktree" />
        </SegmentedControl>
      </StackItem>
    </HStack>
  );
}
