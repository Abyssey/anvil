import { Badge, Banner, Button, CodeBlock, Divider, HStack, Text, VStack } from "@astryxdesign/core";
import { inferCodeLanguage } from "@/shared/codeLanguage";
import { formatDurationCompact } from "../../trace/toolSummary";
import type { TrailInspectPayload } from "../../trace/types";
import { KeyValueRows, RawJsonDisclosure, statusBadge } from "./InspectorPrimitives";

export function ToolOrGuardDetail({
  payload,
  onJumpToDiff,
}: {
  payload: Extract<TrailInspectPayload, { kind: "tool" | "guardrail" | "stream_error" }>;
  onJumpToDiff: (fp: string) => void;
}) {
  if (payload.kind === "stream_error") {
    return (
      <VStack gap={3} width="100%">
        <HStack gap={1.5} vAlign="center">
          <Badge label="Stream Error" variant="red" />
          <Text type="supporting" color="secondary">
            {`${payload.mode} mode`}
          </Text>
        </HStack>

        <Divider />
        <VStack gap={1.5} width="100%">
          <Text type="label" weight="semibold">
            Input
          </Text>
          <Text type="body" size="sm">
            {payload.userPrompt || "(no prompt)"}
          </Text>
        </VStack>

        <Divider />
        <VStack gap={1.5} width="100%">
          <Text type="label" weight="semibold">
            Error Output
          </Text>
          <CodeBlock
            code={payload.errorMessage}
            language="plaintext"
            title="Error message"
            size="sm"
            isWrapped
            maxHeight={280}
            width="100%"
          />
        </VStack>
      </VStack>
    );
  }

  const isGuard = payload.kind === "guardrail";
  const inputItems = payload.inputItems ?? [];
  const editFp =
    payload.kind === "tool" && payload.editable && payload.filePath ? payload.filePath : null;

  const metaParts: string[] = [];
  if (!isGuard && payload.subagent) metaParts.push(payload.subagent);
  if (payload.turnIndex != null) metaParts.push(`Turn ${payload.turnIndex}`);
  if (payload.durationMs != null) metaParts.push(formatDurationCompact(payload.durationMs));

  return (
    <VStack gap={3} width="100%">
      <HStack hAlign="between" vAlign="center" gap={1.5} wrap="wrap" width="100%">
        <HStack gap={1.5} vAlign="center" wrap="wrap">
          <Badge label={payload.toolName} variant={isGuard ? "orange" : "neutral"} />
          {isGuard ? (
            <Badge label={`${payload.guardrailKind} blocked`} variant="red" />
          ) : (
            statusBadge(payload.status)
          )}
          {metaParts.length > 0 && (
            <Text type="supporting" color="secondary" hasTabularNumbers>
              {metaParts.join(" · ")}
            </Text>
          )}
        </HStack>
        {editFp && (
          <Button label="Open Diff" variant="secondary" size="sm" onClick={() => onJumpToDiff(editFp)} />
        )}
      </HStack>

      <Divider />
      <VStack gap={2} width="100%">
        <Text type="label" weight="semibold">
          Input
        </Text>
        {inputItems.length > 0 ? (
          <KeyValueRows items={inputItems} />
        ) : (
          <Text type="supporting" color="secondary">
            {isGuard ? payload.toolName : payload.targetSummary}
          </Text>
        )}
        {!isGuard && payload.diffPreview && (
          <CodeBlock
            code={payload.diffPreview}
            language={payload.filePath ? inferCodeLanguage(payload.filePath) : "plaintext"}
            title="Patch preview"
            isDiff
            hasLineNumbers
            size="sm"
            maxHeight={260}
            width="100%"
          />
        )}
        {!isGuard && !payload.diffPreview && payload.writtenContent && (
          <CodeBlock
            code={payload.writtenContent}
            language={payload.outputLanguage ?? "plaintext"}
            title="Written content"
            hasLineNumbers
            size="sm"
            maxHeight={220}
            width="100%"
          />
        )}
        {payload.command && (
          <CodeBlock
            code={payload.command}
            language="bash"
            title="Command"
            size="sm"
            isWrapped
            maxHeight={140}
            width="100%"
          />
        )}
        <RawJsonDisclosure json={payload.argsJson} />
      </VStack>

      <Divider />
      <VStack gap={2} width="100%">
        <HStack hAlign="between" vAlign="center" width="100%">
          <Text type="label" weight="semibold">
            Output
          </Text>
          {!isGuard && statusBadge(payload.status)}
        </HStack>
        {isGuard && (
          <Banner
            status="warning"
            collapsible={false}
            title={`${payload.guardrailKind} guard triggered`}
            description={payload.reason}
          />
        )}
        <CodeBlock
          code={
            isGuard
              ? payload.fullOutput
              : payload.output ||
                (payload.status === "running"
                  ? "Running tool..."
                  : "(no output returned)")
          }
          language={isGuard ? "plaintext" : (payload.outputLanguage ?? "plaintext")}
          title={isGuard ? "Guard log" : payload.status === "error" ? "Error output" : "Result"}
          size="sm"
          isWrapped
          maxHeight={300}
          width="100%"
        />
      </VStack>
    </VStack>
  );
}
