import { Badge, CodeBlock, Collapsible, HStack, StackItem, Text, VStack } from "@astryxdesign/core";
import type { TrailInspectPayload, TrailKeyValue } from "../../trace/types";

export type TrailInspectorSelection =
  | { mode: "prompt"; focusTurnIndex?: number }
  | { mode: "issues" }
  | { mode: "task"; taskId: string; payload: TrailInspectPayload };

export const STATUS_LABEL: Record<
  string,
  { text: string; variant: "success" | "error" | "warning" | "info" | "neutral" }
> = {
  success: { text: "성공", variant: "success" },
  running: { text: "실행 중", variant: "info" },
  pending: { text: "대기 중", variant: "neutral" },
  error: { text: "실패", variant: "error" },
  cancelled: { text: "취소됨", variant: "warning" },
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
  label = "원문 인자 (Raw JSON) 보기",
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
  if (!selection) return "상세 정보";
  if (selection.mode === "prompt") return "프롬프트 및 컨텍스트";
  if (selection.mode === "issues") return "차단 및 오류 내역";
  const p = selection.payload;
  if (p.kind === "prompt") {
    return p.turnIndex ? `Turn ${p.turnIndex} · 요청 프롬프트` : "프롬프트 및 컨텍스트";
  }
  if (p.kind === "guardrail") return `${p.guardrailKind} 차단 상세`;
  if (p.kind === "stream_error") return "실행 오류 상세";
  if (p.kind === "interrupt") return p.title;
  if (p.kind === "reasoning") {
    return (
      p.stepTitle ??
      (p.stepIndex != null ? `Turn ${p.turnIndex} · Step ${p.stepIndex}` : `Turn ${p.turnIndex} 응답`)
    );
  }
  return p.kind === "subagent" ? `서브에이전트 · ${p.subagentType}` : `도구 실행 · ${p.toolName}`;
}
