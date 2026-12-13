import { Badge, CodeBlock, Collapsible, HStack, StackItem, Text, VStack } from "@astryxdesign/core";
import type { TrailInspectPayload, TrailKeyValue } from "../../trace/types";

export type TrailInspectorSelection =
  | { mode: "prompt"; focusTurnIndex?: number }
  | { mode: "issues" }
  | { mode: "task"; taskId: string; payload: TrailInspectPayload };

const STATUS_LABEL: Record<
  string,
  { text: string; variant: "blue" | "orange" | "red" | "neutral" }
> = {
  success: { text: "Done", variant: "neutral" },
  running: { text: "Running", variant: "blue" },
  pending: { text: "Pending", variant: "neutral" },
  error: { text: "Failed", variant: "red" },
  cancelled: { text: "Cancelled", variant: "orange" },
};

export function statusBadge(status: string) {
  const s = STATUS_LABEL[status] ?? { text: status, variant: "neutral" as const };
  return <Badge label={s.text} variant={s.variant} />;
}

export function KeyValueRows({ items }: { items: readonly TrailKeyValue[] }) {
  if (items.length === 0) return null;
  return (
    <VStack gap={1} width="100%">
      {items.map((it, idx) => (
        <HStack key={`${it.label}-${idx}`} gap={2} vAlign="start" width="100%" wrap="wrap">
          <StackItem size="static">
            <Text type="supporting" color="secondary">
              {`${it.label}:`}
            </Text>
          </StackItem>
          <StackItem size="fill">
            <Text type="body" size="sm" weight={it.code ? "semibold" : undefined}>
              {it.value}
            </Text>
          </StackItem>
        </HStack>
      ))}
    </VStack>
  );
}

export function RawJsonDisclosure({
  json,
  label = "View raw arguments (JSON)",
}: {
  json: string;
  label?: string;
}) {
  if (!json || json === "{}") return null;
  return (
    <Collapsible
      defaultIsOpen={false}
      chevronPosition="start"
      trigger={
        <Text type="supporting" color="secondary">
          {label}
        </Text>
      }
    >
      <CodeBlock code={json} language="json" size="sm" isWrapped maxHeight={200} width="100%" />
    </Collapsible>
  );
}

export function panelHeading(selection: TrailInspectorSelection | null): string {
  if (!selection) return "Details";
  if (selection.mode === "prompt") return "Prompt & Context";
  if (selection.mode === "issues") return "Issues & Guardrails";
  const p = selection.payload;
  if (p.kind === "prompt") {
    return p.turnIndex ? `Turn ${p.turnIndex} · Prompt` : "Prompt & Context";
  }
  if (p.kind === "guardrail") return `${p.guardrailKind} Guard`;
  if (p.kind === "stream_error") return "Stream Error";
  if (p.kind === "interrupt") return p.title;
  if (p.kind === "reasoning") {
    return (
      p.stepTitle ??
      (p.stepIndex != null ? `Turn ${p.turnIndex} · Step ${p.stepIndex}` : `Turn ${p.turnIndex} Response`)
    );
  }
  return p.kind === "subagent" ? `Subagent · ${p.subagentType}` : `Tool · ${p.toolName}`;
}
