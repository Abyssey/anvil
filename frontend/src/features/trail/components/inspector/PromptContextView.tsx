import { Badge, Card, CodeBlock, HStack, Text, VStack } from "@astryxdesign/core";
import type { RunMode } from "@/features/sessions";
import type { TurnTraceItem } from "../../trace/types";
import type { PromptPreviewResponse } from "@/features/agent";

export interface PromptContextViewProps {
  mode: RunMode;
  modelName: string;
  enableThinking: boolean;
  workspacePath: string;
  orderedTurns: readonly TurnTraceItem[];
  pinnedSkills: readonly string[];
  installedSkills: ReadonlyArray<{ scope: string; name: string }>;
  promptPreview: PromptPreviewResponse | null;
  memoryContent: string;
  isLoadingPrompt: boolean;
  promptError: string | null;
}

export function PromptContextView({
  mode,
  modelName,
  enableThinking,
  workspacePath,
  orderedTurns,
  pinnedSkills,
  installedSkills,
  promptPreview,
  memoryContent,
  isLoadingPrompt,
  promptError,
}: PromptContextViewProps) {
  return (
    <VStack gap={3} width="100%">
      <HStack gap={1} wrap="wrap" vAlign="center">
        <Badge label={`모드: ${mode.toUpperCase()}`} variant="info" />
        <Badge label={`모델: ${modelName || "미설정"}`} variant="neutral" />
        <Badge
          label={`Thinking: ${enableThinking ? "ON" : "OFF"}`}
          variant={enableThinking ? "purple" : "neutral"}
        />
      </HStack>
      <Card variant="muted" width="100%">
        <VStack gap={1.5} width="100%">
          <Badge label={`1. 사용자 요청 프롬프트 (${orderedTurns.length})`} variant="neutral" />
          {orderedTurns.length > 0 ? (
            orderedTurns.map((t) => (
              <CodeBlock
                key={t.assistantMessageId}
                code={t.userPrompt || "(빈 메시지)"}
                language="markdown"
                title={`Turn ${t.turnIndex} · 사용자 입력`}
                size="sm"
                isWrapped
                maxHeight={180}
                width="100%"
              />
            ))
          ) : (
            <Text type="supporting" color="secondary">
              아직 전송된 프롬프트가 없습니다.
            </Text>
          )}
        </VStack>
      </Card>
      {(pinnedSkills.length > 0 || installedSkills.length > 0) && (
        <Card variant="muted" width="100%">
          <VStack gap={1.5} width="100%">
            <Text type="label" weight="semibold">
              활성 스킬 컨텍스트
            </Text>
            <HStack gap={1} wrap="wrap">
              {pinnedSkills.map((s) => (
                <Badge key={s} label={`고정: /${s}`} variant="purple" />
              ))}
              {installedSkills.slice(0, 6).map((s) => (
                <Badge key={`${s.scope}-${s.name}`} label={s.name} variant="neutral" />
              ))}
            </HStack>
          </VStack>
        </Card>
      )}
      <Card variant="muted" width="100%">
        <VStack gap={1.5} width="100%">
          <HStack hAlign="between" vAlign="center" width="100%">
            <Badge label="2. 조합된 시스템 프롬프트" variant="info" />
            {isLoadingPrompt && <Badge label="불러오는 중..." variant="info" />}
          </HStack>
          {promptError && (
            <Text type="supporting" color="secondary">
              {promptError}
            </Text>
          )}
          <CodeBlock
            code={
              promptPreview?.assembled_system_prompt ??
              `RunPromptMiddleware (${mode.toUpperCase()} mode)\nWorkspace: ${workspacePath}`
            }
            language="markdown"
            title="Assembled System Prompt"
            size="sm"
            isWrapped
            maxHeight={260}
            isCollapsible
            collapsibleThreshold={12}
            width="100%"
          />
        </VStack>
      </Card>
      {(promptPreview?.repo_agents_md || memoryContent) && (
        <VStack gap={1.5} width="100%">
          <Text type="label" weight="semibold">
            프로젝트 메모리 및 규칙
          </Text>
          {promptPreview?.repo_agents_md && (
            <CodeBlock
              code={promptPreview.repo_agents_md}
              language="markdown"
              title="AGENTS.md"
              size="sm"
              isWrapped
              maxHeight={180}
              isCollapsible
              collapsibleThreshold={10}
              width="100%"
            />
          )}
          {memoryContent && (
            <CodeBlock
              code={memoryContent}
              language="markdown"
              title="/memories/project/AGENTS.md"
              size="sm"
              isWrapped
              maxHeight={180}
              isCollapsible
              collapsibleThreshold={10}
              width="100%"
            />
          )}
        </VStack>
      )}
      {promptPreview && Object.keys(promptPreview.subagent_prompts).length > 0 && (
        <VStack gap={1.5} width="100%">
          <Text type="label" weight="semibold">
            서브에이전트 시스템 프롬프트
          </Text>
          {Object.entries(promptPreview.subagent_prompts).map(([name, text]) => (
            <CodeBlock
              key={name}
              code={text}
              language="markdown"
              title={`subagent: ${name}`}
              size="sm"
              isWrapped
              maxHeight={180}
              isCollapsible
              collapsibleThreshold={8}
              width="100%"
            />
          ))}
        </VStack>
      )}
    </VStack>
  );
}
