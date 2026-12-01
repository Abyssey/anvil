import type { ReactNode } from "react";
import { Banner, Button, CodeBlock, HStack, Text, VStack } from "@astryxdesign/core";
import { useWorkspace } from "../../state/workspaceContext";

export function PlanReviewBanner(p: {
  description: string;
  topContent?: ReactNode;
  startAction?: ReactNode;
  middleAction?: ReactNode;
}) {
  const { state, actions } = useWorkspace();
  return (
    <Banner status="info" collapsible={false} title="Plan ready for review" description={p.description}>
      <VStack gap={2}>
        {p.topContent}
        <HStack gap={2} hAlign="end">
          {p.startAction}
          <Button label="Cancel" variant="ghost" size="sm" isDisabled={state.isStreaming} onClick={() => void actions.resumeInterrupt("deny")} />
          {p.middleAction}
          <Button label="Proceed" variant="primary" size="sm" isDisabled={state.isStreaming} onClick={() => void actions.resumeInterrupt("approve")} />
        </HStack>
      </VStack>
    </Banner>
  );
}

export function ShellApprovalCard() {
  const { state, actions } = useWorkspace();
  const pending = state.activeSession?.pending_interrupt;
  if (pending?.kind !== "shell_approval") return null;
  return (
    <Banner status="warning" collapsible={false} title="Shell command approval required"
      description={pending.reason ?? "Confirm before running this command on the host."}>
      <VStack gap={3}>
        <CodeBlock code={pending.command ?? ""} language="bash" width="100%" hasCopyButton={false} />
        <Text type="supporting" color="secondary">{`Workspace: ${pending.workspace ?? state.workspacePath}`}</Text>
        <HStack gap={2} hAlign="end">
          <Button label="Deny" variant="destructive" size="sm" isDisabled={state.isStreaming} onClick={() => void actions.resumeInterrupt("deny")} />
          <Button label="Approve" variant="primary" size="sm" isDisabled={state.isStreaming} onClick={() => void actions.resumeInterrupt("approve")} />
        </HStack>
      </VStack>
    </Banner>
  );
}
