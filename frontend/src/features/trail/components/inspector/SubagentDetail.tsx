import { Badge, Button, Card, CodeBlock, Collapsible, HStack, List, ListItem, Markdown, Text, VStack } from "@astryxdesign/core";
import { MARKDOWN_PLUGINS } from "@/shared/markdown";
import { scrubArgsJson } from "../../trace/scrub";
import { formatDurationCompact } from "../../trace/toolSummary";
import type { TrailInspectPayload } from "../../trace/types";
import { RawJsonDisclosure, statusBadge } from "./InspectorPrimitives";

export interface SubagentDetailProps {
  payload: Extract<TrailInspectPayload, { kind: "subagent" }>;
  subagentSystemPrompt?: string;
  showRawOutput: boolean;
  onToggleRawOutput: () => void;
  onSelectPayload: (taskId: string, payload: TrailInspectPayload) => void;
}

export function SubagentDetail({
  payload,
  subagentSystemPrompt,
  showRawOutput,
  onToggleRawOutput,
  onSelectPayload,
}: SubagentDetailProps) {
  return (
    <VStack gap={2} width="100%">
      <HStack gap={1} wrap="wrap" vAlign="center">
        <Badge label={`서브에이전트: ${payload.subagentType}`} variant="purple" />
        {statusBadge(payload.status)}
        {payload.durationMs != null && (
          <Badge label={formatDurationCompact(payload.durationMs)} variant="neutral" />
        )}
      </HStack>

      <Card variant="muted" width="100%">
        <VStack gap={1.5} width="100%">
          <Badge label="1. 입력 지시문 (Input)" variant="neutral" />
          <Text type="body" size="sm" weight="semibold">
            {payload.description || "(설명 없음)"}
          </Text>
          {payload.promptText && payload.promptText !== payload.description && (
            <CodeBlock
              code={payload.promptText}
              language="markdown"
              title="상세 위임 프롬프트"
              size="sm"
              isWrapped
              maxHeight={180}
              width="100%"
            />
          )}
          {subagentSystemPrompt && (
            <Collapsible
              defaultIsOpen={false}
              chevronPosition="start"
              trigger={
                <Text type="supporting" color="secondary">
                  {`${payload.subagentType} 시스템 프롬프트 보기`}
                </Text>
              }
            >
              <CodeBlock
                code={subagentSystemPrompt}
                language="markdown"
                size="sm"
                isWrapped
                maxHeight={160}
                width="100%"
              />
            </Collapsible>
          )}
          <RawJsonDisclosure json={payload.argsJson} />
        </VStack>
      </Card>

      {payload.childCalls.length > 0 && (
        <Card variant="muted" width="100%">
          <VStack gap={1} width="100%">
            <Badge label={`2. 내부 도구 실행 (${payload.childCalls.length}건)`} variant="info" />
            <List density="compact" hasDividers={false}>
              {payload.childCalls.map((c) => (
                <ListItem
                  key={c.id}
                  label={c.name}
                  description={c.target}
                  onClick={() =>
                    onSelectPayload(`child-${c.id}`, {
                      kind: "tool",
                      turnIndex: payload.turnIndex,
                      toolName: c.name,
                      status: c.status,
                      targetSummary: c.target,
                      argsJson: c.argsJson || scrubArgsJson({}),
                      output: c.output,
                      durationMs: c.durationMs,
                      subagent: payload.subagentType,
                    })
                  }
                  endContent={
                    <HStack gap={1} vAlign="center">
                      {c.durationMs != null && (
                        <Badge label={formatDurationCompact(c.durationMs)} variant="neutral" />
                      )}
                      {statusBadge(c.status)}
                    </HStack>
                  }
                />
              ))}
            </List>
          </VStack>
        </Card>
      )}

      <Card variant="muted" width="100%">
        <VStack gap={1.5} width="100%">
          <HStack hAlign="between" vAlign="center" width="100%">
            <Badge
              label="3. 출력 리포트 (Output)"
              variant={payload.status === "error" ? "error" : "success"}
            />
            {payload.output.trim() && (
              <Button
                label={showRawOutput ? "렌더링 보기" : "원문 보기"}
                variant="ghost"
                size="sm"
                onClick={onToggleRawOutput}
              />
            )}
          </HStack>
          {payload.output.trim() ? (
            showRawOutput ? (
              <CodeBlock
                code={payload.output}
                language="markdown"
                size="sm"
                isWrapped
                maxHeight={300}
                width="100%"
              />
            ) : (
              <Markdown contentWidth="100%" density="compact" plugins={MARKDOWN_PLUGINS}>
                {payload.output}
              </Markdown>
            )
          ) : (
            <Text type="supporting" color="secondary">
              {payload.status === "running"
                ? "서브에이전트가 코드베이스를 탐색 중입니다..."
                : "(반환된 리포트 없음)"}
            </Text>
          )}
        </VStack>
      </Card>
    </VStack>
  );
}
