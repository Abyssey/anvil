import { Banner, Button, CodeBlock, HStack, Text, VStack } from "@astryxdesign/core";
import { useSessionsStore } from "../store";

export interface ShellApprovalCardProps {
  workspacePath: string;
  onResumeInterrupt: (decision: "approve" | "deny") => Promise<void>;
}

export function ShellApprovalCard({
  workspacePath,
  onResumeInterrupt,
}: ShellApprovalCardProps) {
  const pending = useSessionsStore((s) => s.activeSession?.pending_interrupt ?? null);
  const isStreaming = useSessionsStore((s) => s.isStreaming);
  if (pending?.kind !== "shell_approval" && pending?.kind !== "mcp_tool_approval") return null;

  const isMcp = pending.kind === "mcp_tool_approval";
  const title = isMcp
    ? (pending.summary || "MCP tool approval required")
    : "Shell command approval required";
  const description =
    pending.reason ??
    (isMcp
      ? "Confirm before executing this external MCP tool."
      : "Confirm before running this command on the host.");

  return (
    <Banner
      status="warning"
      collapsible={false}
      title={title}
      description={description}
    >
      <VStack gap={3}>
        <CodeBlock
          code={pending.command ?? ""}
          language={isMcp ? "json" : "bash"}
          width="100%"
          hasCopyButton={false}
        />
        <Text type="supporting" color="secondary">
          {isMcp
            ? `MCP Server: ${pending.workspace ?? "external"}`
            : `Workspace: ${pending.workspace ?? workspacePath}`}
        </Text>
        <HStack gap={2} hAlign="end">
          <Button
            label="Deny"
            variant="destructive"
            size="sm"
            isDisabled={isStreaming}
            onClick={() => void onResumeInterrupt("deny")}
          />
          <Button
            label="Approve"
            variant="primary"
            size="sm"
            isDisabled={isStreaming}
            onClick={() => void onResumeInterrupt("approve")}
          />
        </HStack>
      </VStack>
    </Banner>
  );
}
