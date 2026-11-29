import { useEffect, useState } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { LayoutPanel } from "@astryxdesign/core/Layout";
import { List, ListItem } from "@astryxdesign/core/List";
import { Section } from "@astryxdesign/core/Section";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { Toolbar } from "@astryxdesign/core/Toolbar";
import { ExclamationTriangleIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { apiClient } from "../../api/client";
import type { PromptPreviewResponse } from "../../api/types";
import { useWorkspace } from "../../state/workspaceContext";
import type { TrailInspectPayload } from "../../utils/agenttrailGraph";
import {
  formatDurationCompact,
  scrubArgsJson,
  type TurnTraceItem,
} from "../../utils/sessionTrace";

export type TrailInspectorSelection =
  | { mode: "prompt"; focusTurnIndex?: number }
  | { mode: "issues" }
  | { mode: "task"; taskId: string; payload: TrailInspectPayload };

interface TrailInspectorPanelProps {
  selection: TrailInspectorSelection | null;
  turns: readonly TurnTraceItem[];
  issues: readonly TrailInspectPayload[];
  onClose: () => void;
  onSelectPayload: (taskId: string, payload: TrailInspectPayload) => void;
  onJumpToDiff: (filePath: string) => void;
}

function IssueDetailCard({ payload }: { payload: TrailInspectPayload }) {
  if (payload.kind === "guardrail") {
    return (
      <Section variant="section" padding={2}>
        <VStack gap={2} width="100%">
          <HStack hAlign="between" vAlign="center" gap={1.5} wrap="wrap">
            <HStack gap={1} vAlign="center">
              <Badge label={payload.guardrailKind} variant="warning" />
              <Badge label={payload.toolName} variant="error" />
            </HStack>
            <HStack gap={1} vAlign="center">
              <Badge label={`Turn ${payload.turnIndex}`} variant="neutral" />
              {payload.durationMs != null && (
                <Badge label={formatDurationCompact(payload.durationMs)} variant="neutral" />
              )}
            </HStack>
          </HStack>

          <Banner
            status="warning"
            collapsible={false}
            title={`${payload.guardrailKind} blocked ${payload.toolName}`}
            description={payload.reason}
          />

          {payload.command && (
            <CodeBlock
              code={payload.command}
              language="bash"
              title="Command"
              width="100%"
              size="sm"
              isWrapped
            />
          )}

          <CodeBlock
            code={payload.argsJson}
            language="json"
            title="Arguments"
            width="100%"
            size="sm"
            isWrapped
            maxHeight={180}
          />

          <CodeBlock
            code={payload.fullOutput}
            language="plaintext"
            title="Guardrail Output"
            width="100%"
            size="sm"
            isWrapped
            maxHeight={260}
          />
        </VStack>
      </Section>
    );
  }

  if (payload.kind === "stream_error") {
    return (
      <Section variant="section" padding={2}>
        <VStack gap={2} width="100%">
          <HStack gap={1} vAlign="center" wrap="wrap">
            <Badge label="StreamError" variant="error" />
            <Badge label={payload.mode} variant="neutral" />
          </HStack>
          <CodeBlock
            code={payload.errorMessage}
            language="plaintext"
            title="Execution / API Error"
            width="100%"
            size="sm"
            isWrapped
            maxHeight={260}
          />
          {payload.userPrompt && (
            <CodeBlock
              code={payload.userPrompt}
              language="markdown"
              title="Triggering User Prompt"
              width="100%"
              size="sm"
              isWrapped
              maxHeight={180}
            />
          )}
        </VStack>
      </Section>
    );
  }

  if (payload.kind === "tool") {
    const isErr = payload.status === "error" || payload.status === "cancelled";
    return (
      <Section variant="section" padding={2}>
        <VStack gap={2} width="100%">
          <HStack hAlign="between" vAlign="center" gap={1.5} wrap="wrap">
            <HStack gap={1} vAlign="center">
              <Badge label={payload.toolName} variant={isErr ? "error" : "info"} />
              <Badge label={payload.status} variant={isErr ? "error" : "success"} />
              {payload.subagent && <Badge label={payload.subagent} variant="purple" />}
            </HStack>
            <HStack gap={1} vAlign="center">
              {payload.turnIndex != null && (
                <Badge label={`Turn ${payload.turnIndex}`} variant="neutral" />
              )}
              {payload.durationMs != null && (
                <Badge label={formatDurationCompact(payload.durationMs)} variant="neutral" />
              )}
            </HStack>
          </HStack>

          <Text type="supporting" color="secondary">
            {payload.targetSummary}
          </Text>

          {payload.command && (
            <CodeBlock
              code={payload.command}
              language="bash"
              title="Command"
              width="100%"
              size="sm"
              isWrapped
            />
          )}

          <CodeBlock
            code={payload.argsJson}
            language="json"
            title="Arguments"
            width="100%"
            size="sm"
            isWrapped
            maxHeight={180}
          />

          <CodeBlock
            code={payload.output || "(No output recorded)"}
            language="plaintext"
            title={isErr ? "Full Error Output" : "Tool Output"}
            width="100%"
            size="sm"
            isWrapped
            maxHeight={280}
          />
        </VStack>
      </Section>
    );
  }

  return null;
}

function panelHeading(selection: TrailInspectorSelection | null): string {
  if (!selection) return "Trail Inspector";
  if (selection.mode === "prompt") return "Prompt & Context";
  if (selection.mode === "issues") return "Blocks & Errors";
  const p = selection.payload;
  if (p.kind === "prompt") return "Prompt & Context";
  if (p.kind === "guardrail") return `${p.guardrailKind} Block`;
  if (p.kind === "stream_error") return "Stream / Model Error";
  if (p.kind === "reasoning") {
    return p.stepIndex != null
      ? `Turn ${p.turnIndex} · Step ${p.stepIndex}`
      : `Turn ${p.turnIndex} Reasoning`;
  }
  if (p.kind === "subagent") return `Subagent: ${p.subagentType}`;
  return `${p.toolName} Details`;
}

export function TrailInspectorPanel({
  selection,
  turns,
  issues,
  onClose,
  onSelectPayload,
  onJumpToDiff,
}: TrailInspectorPanelProps) {
  const { state } = useWorkspace();
  const [promptPreview, setPromptPreview] = useState<PromptPreviewResponse | null>(null);
  const [memoryContent, setMemoryContent] = useState<string>("");
  const [promptError, setPromptError] = useState<string | null>(null);
  const [isLoadingPrompt, setIsLoadingPrompt] = useState(false);

  const isPromptMode =
    selection?.mode === "prompt" ||
    (selection?.mode === "task" && selection.payload.kind === "prompt") ||
    (selection?.mode === "task" && selection.payload.kind === "subagent");

  const focusTurnIndex =
    selection?.mode === "prompt"
      ? selection.focusTurnIndex
      : selection?.mode === "task" && selection.payload.kind === "prompt"
        ? selection.payload.turnIndex
        : undefined;

  useEffect(() => {
    if (!isPromptMode || !state.workspacePath) return;
    let cancelled = false;
    setIsLoadingPrompt(true);
    setPromptPreview(null);
    setPromptError(null);

    const previewFn = apiClient.getPromptPreview;
    const memoryFn =
      state.activeProjectId && apiClient.getProjectMemory
        ? apiClient.getProjectMemory(state.activeProjectId)
        : Promise.resolve(null);

    const previewPromise = previewFn
      ? previewFn(state.workspacePath, state.mode)
      : Promise.resolve(null);

    Promise.allSettled([previewPromise, memoryFn]).then(([prevRes, memRes]) => {
      if (cancelled) return;
      if (prevRes.status === "fulfilled") {
        setPromptPreview(prevRes.value);
      } else {
        setPromptError("Unable to load runtime system prompt preview.");
      }
      if (memRes.status === "fulfilled" && memRes.value) {
        setMemoryContent(memRes.value.content);
      } else {
        setMemoryContent("");
      }
      setIsLoadingPrompt(false);
    });

    return () => {
      cancelled = true;
    };
  }, [isPromptMode, state.workspacePath, state.mode, state.activeProjectId]);

  if (!selection) {
    return null;
  }

  const orderedTurns =
    focusTurnIndex != null
      ? [
          ...turns.filter((t) => t.turnIndex === focusTurnIndex),
          ...turns.filter((t) => t.turnIndex !== focusTurnIndex),
        ]
      : [...turns].reverse();

  const renderPromptSection = () => (
    <VStack gap={3} width="100%">
      <HStack gap={1} wrap="wrap" vAlign="center">
        <Badge label={`Mode: ${state.mode.toUpperCase()}`} variant="info" />
        <Badge label={`Model: ${state.settings.model || "Unconfigured"}`} variant="neutral" />
        <Badge
          label={`Thinking: ${state.settings.enableThinking ? "ON" : "OFF"}`}
          variant={state.settings.enableThinking ? "purple" : "neutral"}
        />
      </HStack>

      {(state.pinnedSkills.length > 0 || state.installedSkills.length > 0) && (
        <Section variant="section" padding={2}>
          <VStack gap={1.5} width="100%">
            <Text type="label" weight="semibold">
              Active Skills Context
            </Text>
            <HStack gap={1} wrap="wrap">
              {state.pinnedSkills.map((skill) => (
                <Badge key={skill} label={`Pinned: ${skill}`} variant="info" />
              ))}
              {state.installedSkills.slice(0, 6).map((skill) => (
                <Badge key={`${skill.scope}-${skill.name}`} label={skill.name} variant="neutral" />
              ))}
            </HStack>
          </VStack>
        </Section>
      )}

      <VStack gap={1.5} width="100%">
        <Text type="label" weight="semibold">
          {`User Prompts (${orderedTurns.length})`}
        </Text>
        {orderedTurns.length > 0 ? (
          orderedTurns.map((turn) => (
            <CodeBlock
              key={turn.assistantMessageId}
              code={turn.userPrompt || "(Empty user message)"}
              language="markdown"
              title={`Turn ${turn.turnIndex} · User Prompt`}
              width="100%"
              size="sm"
              isWrapped
              maxHeight={200}
            />
          ))
        ) : (
          <Text type="supporting" color="secondary">
            No user prompt sent yet. Type below to run the agent.
          </Text>
        )}
      </VStack>

      <VStack gap={1.5} width="100%">
        <HStack hAlign="between" vAlign="center" width="100%">
          <Text type="label" weight="semibold">
            Injected System Prompt
          </Text>
          {isLoadingPrompt && <Badge label="Loading..." variant="info" />}
        </HStack>
        {promptError && (
          <Text type="supporting" color="secondary">
            {promptError}
          </Text>
        )}
        <CodeBlock
          code={
            promptPreview?.assembled_system_prompt ??
            `RunPromptMiddleware (${state.mode.toUpperCase()} mode)\nWorkspace: ${state.workspacePath}`
          }
          language="markdown"
          title="Assembled System Prompt"
          width="100%"
          size="sm"
          isWrapped
          maxHeight={280}
          isCollapsible
          collapsibleThreshold={12}
        />
      </VStack>

      {(promptPreview?.repo_agents_md || memoryContent) && (
        <VStack gap={1.5} width="100%">
          <Text type="label" weight="semibold">
            Project Memory & Instructions
          </Text>
          {promptPreview?.repo_agents_md && (
            <CodeBlock
              code={promptPreview.repo_agents_md}
              language="markdown"
              title="AGENTS.md"
              width="100%"
              size="sm"
              isWrapped
              maxHeight={200}
              isCollapsible
              collapsibleThreshold={10}
            />
          )}
          {memoryContent && (
            <CodeBlock
              code={memoryContent}
              language="markdown"
              title="/memories/project/AGENTS.md"
              width="100%"
              size="sm"
              isWrapped
              maxHeight={200}
              isCollapsible
              collapsibleThreshold={10}
            />
          )}
        </VStack>
      )}

      {promptPreview && Object.keys(promptPreview.subagent_prompts).length > 0 && (
        <VStack gap={1.5} width="100%">
          <Text type="label" weight="semibold">
            Subagent System Prompts
          </Text>
          {Object.entries(promptPreview.subagent_prompts).map(([name, text]) => (
            <CodeBlock
              key={name}
              code={text}
              language="markdown"
              title={`subagent: ${name}`}
              width="100%"
              size="sm"
              isWrapped
              maxHeight={200}
              isCollapsible
              collapsibleThreshold={8}
            />
          ))}
        </VStack>
      )}
    </VStack>
  );

  const renderTaskPayload = (payload: TrailInspectPayload) => {
    if (payload.kind === "prompt") {
      return renderPromptSection();
    }
    if (
      payload.kind === "guardrail" ||
      payload.kind === "stream_error" ||
      payload.kind === "tool"
    ) {
      return <IssueDetailCard payload={payload} />;
    }
    if (payload.kind === "reasoning") {
      return (
        <VStack gap={2} width="100%">
          <HStack gap={1} wrap="wrap" vAlign="center">
            <Badge label={`Turn ${payload.turnIndex}`} variant="neutral" />
            {payload.stepIndex != null && (
              <Badge label={`Step ${payload.stepIndex}`} variant="info" />
            )}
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

          {payload.toolNames.length > 0 && (
            <HStack gap={1} wrap="wrap" vAlign="center">
              <Text type="supporting" color="secondary">
                Called tools:
              </Text>
              {payload.toolNames.map((t, idx) => (
                <Badge key={`${t}-${idx}`} label={t} variant="neutral" />
              ))}
            </HStack>
          )}

          {payload.userPrompt && (
            <CodeBlock
              code={payload.userPrompt}
              language="markdown"
              title="User Prompt"
              width="100%"
              size="sm"
              isWrapped
              maxHeight={160}
            />
          )}

          <CodeBlock
            code={
              payload.thinking.trim() ||
              "(Model did not emit separate <think> reasoning content for this turn.)"
            }
            language="markdown"
            title="Model Reasoning (<think>)"
            width="100%"
            size="sm"
            isWrapped
            maxHeight={260}
          />

          {payload.assistantContent && (
            <CodeBlock
              code={payload.assistantContent}
              language="markdown"
              title="Assistant Response"
              width="100%"
              size="sm"
              isWrapped
              maxHeight={240}
            />
          )}
        </VStack>
      );
    }

    const subPrompt = promptPreview?.subagent_prompts?.[payload.subagentType];
    return (
      <VStack gap={2} width="100%">
        <HStack gap={1} wrap="wrap" vAlign="center">
          <Badge label={`subagent: ${payload.subagentType}`} variant="purple" />
          <Badge
            label={payload.status}
            variant={payload.status === "error" ? "error" : "success"}
          />
          {payload.durationMs != null && (
            <Badge label={formatDurationCompact(payload.durationMs)} variant="neutral" />
          )}
        </HStack>

        <CodeBlock
          code={payload.description || "(No task description)"}
          language="markdown"
          title="Delegated Task Prompt"
          width="100%"
          size="sm"
          isWrapped
          maxHeight={160}
        />

        <CodeBlock
          code={payload.argsJson}
          language="json"
          title="task() Arguments"
          width="100%"
          size="sm"
          isWrapped
          maxHeight={180}
        />

        {subPrompt && (
          <CodeBlock
            code={subPrompt}
            language="markdown"
            title={`${payload.subagentType} System Prompt`}
            width="100%"
            size="sm"
            isWrapped
            maxHeight={180}
            isCollapsible
            collapsibleThreshold={6}
          />
        )}

        <CodeBlock
          code={payload.output || "(Subagent running or returned empty output)"}
          language="markdown"
          title="Subagent Result"
          width="100%"
          size="sm"
          isWrapped
          maxHeight={220}
        />

        {payload.childCalls.length > 0 && (
          <VStack gap={1} width="100%">
            <Text type="label" weight="semibold">
              {`Child Tool Calls (${payload.childCalls.length})`}
            </Text>
            <List density="compact" hasDividers={false}>
              {payload.childCalls.map((child) => (
                <ListItem
                  key={child.id}
                  label={child.name}
                  description={child.target}
                  onClick={() =>
                    onSelectPayload(`child-${child.id}`, {
                      kind: "tool",
                      turnIndex: payload.turnIndex,
                      toolName: child.name,
                      status: child.status,
                      targetSummary: child.target,
                      argsJson: child.argsJson || scrubArgsJson({}),
                      output: child.output,
                      durationMs: child.durationMs,
                      subagent: payload.subagentType,
                    })
                  }
                  endContent={
                    <Badge
                      label={child.status}
                      variant={child.status === "error" ? "error" : "success"}
                    />
                  }
                />
              ))}
            </List>
          </VStack>
        )}
      </VStack>
    );
  };

  const editableFilePath =
    selection.mode === "task" &&
    selection.payload.kind === "tool" &&
    selection.payload.editable &&
    selection.payload.filePath
      ? selection.payload.filePath
      : null;

  return (
    <LayoutPanel
      width={400}
      hasDivider
      padding={0}
      isScrollable
      label="Trail step inspector"
      role="region"
    >
      <Toolbar
        label="Trail inspector header"
        dividers={["bottom"]}
        startContent={
          <HStack gap={1.5} vAlign="center">
            <Text type="label" weight="semibold">
              {panelHeading(selection)}
            </Text>
            {selection.mode === "issues" && issues.length > 0 && (
              <Badge label={String(issues.length)} variant="error" />
            )}
          </HStack>
        }
        endContent={
          <IconButton
            label="Close trail inspector"
            variant="ghost"
            size="sm"
            icon={<Icon icon={XMarkIcon} size="sm" />}
            onClick={onClose}
          />
        }
      />

      <Section variant="transparent" padding={3}>
        {selection.mode === "prompt" ? (
          renderPromptSection()
        ) : selection.mode === "issues" ? (
          issues.length === 0 ? (
            <EmptyState
              isCompact
              icon={<Icon icon={ExclamationTriangleIcon} size="md" color="secondary" />}
              title="No blocked actions or errors"
              description="Guardrail blocks, command failures, and stream errors appear here with full arguments and output logs."
            />
          ) : (
            <VStack gap={2} width="100%">
              {issues.map((item, idx) => (
                <IssueDetailCard key={`issue-${item.kind}-${idx}`} payload={item} />
              ))}
            </VStack>
          )
        ) : (
          <VStack gap={2} width="100%">
            {editableFilePath && (
              <Banner
                status="info"
                collapsible={false}
                title={editableFilePath}
                description="Edited during this run"
                endContent={
                  <Button
                    label="Open Diff"
                    variant="secondary"
                    size="sm"
                    onClick={() => onJumpToDiff(editableFilePath)}
                  />
                }
              />
            )}
            {renderTaskPayload(selection.payload)}
          </VStack>
        )}
      </Section>
    </LayoutPanel>
  );
}
