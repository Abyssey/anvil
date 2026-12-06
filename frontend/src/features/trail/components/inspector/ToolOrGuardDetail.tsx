import { Badge, Banner, Button, Card, CodeBlock, HStack, Text, VStack } from "@astryxdesign/core";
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
      <VStack gap={2} width="100%">
        <Card variant="muted" width="100%">
          <VStack gap={1.5} width="100%">
            <HStack gap={1} vAlign="center">
              <Badge label="1. 입력 (Input)" variant="neutral" />
              <Badge label={`${payload.mode} 모드`} variant="info" />
            </HStack>
            <Text type="body" size="sm">
              {payload.userPrompt || "(사용자 프롬프트 없음)"}
            </Text>
          </VStack>
        </Card>
        <Card variant="muted" width="100%">
          <VStack gap={1.5} width="100%">
            <HStack gap={1} vAlign="center">
              <Badge label="2. 오류 출력 (Output)" variant="error" />
              <Badge label="실행 중단" variant="error" />
            </HStack>
            <CodeBlock
              code={payload.errorMessage}
              language="plaintext"
              title="오류 메시지"
              size="sm"
              isWrapped
              maxHeight={280}
              width="100%"
            />
          </VStack>
        </Card>
      </VStack>
    );
  }

  const isGuard = payload.kind === "guardrail";
  const inputItems = payload.inputItems ?? [];
  const editFp =
    payload.kind === "tool" && payload.editable && payload.filePath ? payload.filePath : null;

  return (
    <VStack gap={2} width="100%">
      <HStack hAlign="between" vAlign="center" gap={1.5} wrap="wrap" width="100%">
        <HStack gap={1} vAlign="center" wrap="wrap">
          <Badge label={payload.toolName} variant={isGuard ? "warning" : "info"} />
          {isGuard ? (
            <Badge label={`${payload.guardrailKind} 차단`} variant="error" />
          ) : (
            statusBadge(payload.status)
          )}
          {!isGuard && payload.subagent && <Badge label={payload.subagent} variant="purple" />}
        </HStack>
        <HStack gap={1} vAlign="center">
          {payload.turnIndex != null && <Badge label={`Turn ${payload.turnIndex}`} variant="neutral" />}
          {payload.durationMs != null && (
            <Badge label={formatDurationCompact(payload.durationMs)} variant="neutral" />
          )}
          {editFp && (
            <Button label="Diff 열기" variant="secondary" size="sm" onClick={() => onJumpToDiff(editFp)} />
          )}
        </HStack>
      </HStack>

      <Card variant="muted" width="100%">
        <VStack gap={2} width="100%">
          <Badge label="1. 입력 (Input)" variant="neutral" />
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
              title="수정 코드 비교 (- 이전 / + 변경)"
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
              title="작성 파일 내용"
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
              title="실행 명령어"
              size="sm"
              isWrapped
              maxHeight={140}
              width="100%"
            />
          )}
          <RawJsonDisclosure json={payload.argsJson} />
        </VStack>
      </Card>

      <Card variant="muted" width="100%">
        <VStack gap={2} width="100%">
          <HStack hAlign="between" vAlign="center" width="100%">
            <Badge
              label="2. 출력 (Output)"
              variant={isGuard || (!isGuard && payload.status === "error") ? "error" : "success"}
            />
            {!isGuard && statusBadge(payload.status)}
          </HStack>
          {isGuard && (
            <Banner
              status="warning"
              collapsible={false}
              title={`${payload.guardrailKind} 안전 가드 작동`}
              description={payload.reason}
            />
          )}
          <CodeBlock
            code={
              isGuard
                ? payload.fullOutput
                : payload.output ||
                  (payload.status === "running"
                    ? "현재 도구를 실행하고 있습니다..."
                    : "(반환된 출력 텍스트 없음)")
            }
            language={isGuard ? "plaintext" : (payload.outputLanguage ?? "plaintext")}
            title={isGuard ? "차단 상세 로그" : payload.status === "error" ? "오류 출력" : "실행 결과"}
            size="sm"
            isWrapped
            maxHeight={300}
            width="100%"
          />
        </VStack>
      </Card>
    </VStack>
  );
}
