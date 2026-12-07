import { Button, HStack, StackItem, Text } from "@astryxdesign/core";
import { ModalFrame } from "@/shared/ui";
import { McpSettingsPane } from "./McpSettingsPane";

export interface McpDialogProps {
  isOpen: boolean;
  workspacePath: string;
  projectId?: string | null;
  onClose: () => void;
}

export function McpDialog({ isOpen, workspacePath, projectId, onClose }: McpDialogProps) {
  return (
    <ModalFrame
      isOpen={isOpen}
      onClose={onClose}
      width={720}
      maxHeight="88dvh"
      title="MCP Servers"
      subtitle="Connect external tools via Model Context Protocol (FastMCP + LangChain)."
      isScrollable
      footer={
        <HStack hAlign="between" vAlign="center" gap={2} width="100%">
          <StackItem size="fill">
            <Text type="supporting" color="secondary">
              Ask mode exposes read-only MCP tools only; Plan/Auto requires approval for non-read-only tools.
            </Text>
          </StackItem>
          <StackItem size="static">
            <Button label="Done" variant="secondary" onClick={onClose} />
          </StackItem>
        </HStack>
      }
    >
      <McpSettingsPane isActive={isOpen} workspacePath={workspacePath} projectId={projectId} />
    </ModalFrame>
  );
}
