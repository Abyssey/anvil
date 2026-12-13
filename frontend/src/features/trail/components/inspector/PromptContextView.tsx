import { Badge, CodeBlock, Divider, HStack, Text, VStack } from "@astryxdesign/core";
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
  const modeLabel =
    mode === "ask" ? "Read-only" : mode === "auto" ? "Full auto" : "Ask before edits";
  return (
    <VStack gap={3} width="100%">
      <HStack gap={1.5} wrap="wrap" vAlign="center">
        <Badge label={modeLabel} variant={mode === "auto" ? "orange" : "neutral"} />
        <Text type="supporting" color="secondary" hasTabularNumbers>
          {`${modelName || "Unconfigured"} · Thinking ${enableThinking ? "On" : "Off"}`}
        </Text>
      </HStack>

      <Divider />
      <VStack gap={1.5} width="100%">
        <Text type="label" weight="semibold">
          {`User Prompts (${orderedTurns.length})`}
        </Text>
        {orderedTurns.length > 0 ? (
          orderedTurns.map((t) => (
            <CodeBlock
              key={t.assistantMessageId}
              code={t.userPrompt || "(empty message)"}
              language="markdown"
              title={`Turn ${t.turnIndex}`}
              size="sm"
              isWrapped
              maxHeight={180}
              width="100%"
            />
          ))
        ) : (
          <Text type="supporting" color="secondary">
            No prompts sent yet.
          </Text>
        )}
      </VStack>

      {(pinnedSkills.length > 0 || installedSkills.length > 0) && (
        <>
          <Divider />
          <VStack gap={1.5} width="100%">
            <Text type="label" weight="semibold">
              Active Skills
            </Text>
            <HStack gap={1} wrap="wrap">
              {pinnedSkills.map((s) => (
                <Badge key={s} label={`/${s}`} variant="neutral" />
              ))}
              {installedSkills.slice(0, 6).map((s) => (
                <Badge key={`${s.scope}-${s.name}`} label={s.name} variant="neutral" />
              ))}
            </HStack>
          </VStack>
        </>
      )}

      <Divider />
      <VStack gap={1.5} width="100%">
        <HStack hAlign="between" vAlign="center" width="100%">
          <Text type="label" weight="semibold">
            System Prompt
          </Text>
          {isLoadingPrompt && (
            <Text type="supporting" color="secondary">
              Loading...
            </Text>
          )}
        </HStack>
        {promptError && (
          <Text type="supporting" color="secondary">
            {promptError}
          </Text>
        )}
        <CodeBlock
          code={
            promptPreview?.assembled_system_prompt ??
            `RunPromptMiddleware (${modeLabel})\nWorkspace: ${workspacePath}`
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

      {(promptPreview?.repo_agents_md || memoryContent) && (
        <>
          <Divider />
          <VStack gap={1.5} width="100%">
            <Text type="label" weight="semibold">
              Project Memory & Rules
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
        </>
      )}

      {promptPreview && Object.keys(promptPreview.subagent_prompts).length > 0 && (
        <>
          <Divider />
          <VStack gap={1.5} width="100%">
            <Text type="label" weight="semibold">
              Subagent Prompts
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
        </>
      )}
    </VStack>
  );
}
