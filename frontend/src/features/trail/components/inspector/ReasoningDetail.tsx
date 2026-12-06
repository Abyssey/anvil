import { Badge, Button, Card, CodeBlock, HStack, List, ListItem, Markdown, Text, VStack } from "@astryxdesign/core";
import { MARKDOWN_PLUGINS } from "@/shared/markdown";
import { formatDurationCompact } from "../../trace/toolSummary";
import type { TrailInspectPayload } from "../../trace/types";
import { statusBadge } from "./InspectorPrimitives";

export interface ReasoningDetailProps {
  payload: Extract<TrailInspectPayload, { kind: "reasoning" }>;
  showRawOutput: boolean;
  onToggleRawOutput: () => void;
  onSelectPayload: (taskId: string, payload: TrailInspectPayload) => void;
}

export function ReasoningDetail({
  payload,
  showRawOutput,
  onToggleRawOutput,
  onSelectPayload,
}: ReasoningDetailProps) {
  const called = payload.calledTools ?? [];
  return (
    <VStack gap={2} width="100%">
      <HStack gap={1} wrap="wrap" vAlign="center">
        <Badge label={`Turn ${payload.turnIndex}`} variant="neutral" />
        {payload.stepIndex != null && <Badge label={`Step ${payload.stepIndex}`} variant="info" />}
        {payload.subagent && <Badge label={payload.subagent} variant="purple" />}
        {payload.durationMs > 0 && (
          <Badge label={formatDurationCompact(payload.durationMs)} variant="neutral" />
        )}
        {payload.inputTokens + payload.outputTokens > 0 && (
          <Badge
            label={`${payload.inputTokens.toLocaleString()} in / ${payload.outputTokens.toLocaleString()} out tok`}
            variant="info"
          />
        )}
      </HStack>

      <Card variant="muted" width="100%">
        <VStack gap={1.5} width="100%">
          <Badge label="1. 입력 컨텍스트 (Input)" variant="neutral" />
          <Text type="body" size="sm">
            {payload.userPrompt || "(사용자 프롬프트 없음)"}
          </Text>
        </VStack>
      </Card>

      <Card variant="muted" width="100%">
        <VStack gap={1.5} width="100%">
          <Badge label="2. 추론 과정 (<think>)" variant="purple" />
          {payload.thinking.trim() ? (
            <Markdown
              contentWidth="100%"
              density="compact"
              isStreaming={payload.isStreaming}
              plugins={MARKDOWN_PLUGINS}
            >
              {payload.thinking}
            </Markdown>
          ) : (
            <Text type="supporting" color="secondary">
              {payload.isStreaming
                ? "모델 추론 토큰을 수신하고 있습니다..."
                : "(별도 <think> 추론 블록 없이 바로 실행되었습니다)"}
            </Text>
          )}
        </VStack>
      </Card>

      <Card variant="muted" width="100%">
        <VStack gap={1.5} width="100%">
          <HStack hAlign="between" vAlign="center" width="100%">
            <Badge label="3. 출력 결정 (Output)" variant="success" />
            {payload.assistantContent && called.length === 0 && (
              <Button
                label={showRawOutput ? "렌더링 보기" : "원문 보기"}
                variant="ghost"
                size="sm"
                onClick={onToggleRawOutput}
              />
            )}
          </HStack>
          {called.length > 0 ? (
            <VStack gap={1} width="100%">
              <Text type="supporting" color="secondary">
                {`호출한 도구 (${called.length}건) — 항목을 클릭하면 입출력 상세로 이동합니다.`}
              </Text>
              <List density="compact" hasDividers={false}>
                {called.map((ct, idx) => (
                  <ListItem
                    key={ct.id || `${ct.name}-${idx}`}
                    label={ct.name}
                    description={ct.target}
                    onClick={
                      ct.inspect
                        ? () =>
                            onSelectPayload(
                              `drill-${ct.id || idx}`,
                              ct.inspect as TrailInspectPayload,
                            )
                        : undefined
                    }
                    endContent={
                      <HStack gap={1} vAlign="center">
                        {ct.durationMs != null && (
                          <Badge label={formatDurationCompact(ct.durationMs)} variant="neutral" />
                        )}
                        {statusBadge(ct.status)}
                      </HStack>
                    }
                  />
                ))}
              </List>
            </VStack>
          ) : payload.assistantContent.trim() ? (
            showRawOutput ? (
              <CodeBlock
                code={payload.assistantContent}
                language="markdown"
                size="sm"
                isWrapped
                maxHeight={320}
                width="100%"
              />
            ) : (
              <Markdown
                contentWidth="100%"
                density="compact"
                isStreaming={payload.isStreaming}
                plugins={MARKDOWN_PLUGINS}
              >
                {payload.assistantContent}
              </Markdown>
            )
          ) : (
            <Text type="supporting" color="secondary">
              {payload.isStreaming
                ? "다음 실행 도구를 결정하는 중입니다..."
                : `호출 도구: ${payload.toolNames.join(", ") || "(없음)"}`}
            </Text>
          )}
        </VStack>
      </Card>
    </VStack>
  );
}
