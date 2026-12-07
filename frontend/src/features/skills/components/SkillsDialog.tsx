import { Button, HStack, StackItem, Text } from "@astryxdesign/core";
import { ModalFrame } from "@/shared/ui";
import { SkillsSettingsPane } from "./SkillsSettingsPane";

export interface SkillsDialogProps {
  isOpen: boolean;
  workspacePath: string;
  projectId?: string | null;
  onClose: () => void;
}

export function SkillsDialog({ isOpen, workspacePath, projectId, onClose }: SkillsDialogProps) {
  return (
    <ModalFrame
      isOpen={isOpen}
      onClose={onClose}
      width={740}
      maxHeight="88dvh"
      title="Skills"
      isScrollable
      footer={
        <HStack hAlign="between" vAlign="center" gap={2} width="100%">
          <StackItem size="fill">
            <Text type="supporting" color="secondary">
              Toggle skills per project. Active skills load on-demand or via /skill-name in chat.
            </Text>
          </StackItem>
          <StackItem size="static">
            <Button label="Done" variant="secondary" onClick={onClose} />
          </StackItem>
        </HStack>
      }
    >
      <SkillsSettingsPane isActive={isOpen} workspacePath={workspacePath} projectId={projectId} />
    </ModalFrame>
  );
}
