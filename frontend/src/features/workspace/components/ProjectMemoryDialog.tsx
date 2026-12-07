import { Button, HStack } from "@astryxdesign/core";
import { ModalFrame } from "@/shared/ui";
import { ProjectMemoryPane } from "./ProjectMemoryPane";

export interface ProjectMemoryDialogProps {
  isOpen: boolean;
  workspacePath: string;
  workspaceName?: string;
  onClose: () => void;
}

export function ProjectMemoryDialog({
  isOpen,
  workspacePath,
  workspaceName,
  onClose,
}: ProjectMemoryDialogProps) {
  return (
    <ModalFrame
      isOpen={isOpen}
      onClose={onClose}
      width={620}
      title={`Project Memory · ${workspaceName ?? "Active Project"}`}
      subtitle="Durable per-project instructions injected at /memories/project/AGENTS.md on every turn."
      footer={
        <HStack hAlign="end" width="100%">
          <Button label="Close" variant="secondary" onClick={onClose} />
        </HStack>
      }
    >
      <ProjectMemoryPane
        isActive={isOpen}
        workspacePath={workspacePath}
        workspaceName={workspaceName}
      />
    </ModalFrame>
  );
}
