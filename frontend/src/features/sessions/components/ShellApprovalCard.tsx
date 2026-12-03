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
  if (pending?.kind !== "shell_approval") return null;

  return (
    <Banner
      status="warning"
      collapsible={false}
      title="Shell command approval required"
      description={pending.reason ?? "Confirm before running this command on the host."}
    >
      <VStack gap={3}>
        <CodeBlock
          code={pending.command ?? ""}
          language="bash"
          width="100%"
          hasCopyButton={false}
        />
        <Text type="supporting" color="secondary">
          {`Workspace: ${pending.workspace ?? workspacePath}`}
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
