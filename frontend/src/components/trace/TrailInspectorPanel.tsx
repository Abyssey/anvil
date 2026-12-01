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
import { formatDurationCompact, scrubArgsJson, type TurnTraceItem } from "../../utils/sessionTrace";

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

function InspectorCode({
  code, language, title, maxHeight, collapsibleThreshold,
}: {
  code: string; language: string; title: string; maxHeight?: number; collapsibleThreshold?: number;
}) {
  return (
    <CodeBlock
      code={code} language={language} title={title} width="100%" size="sm" isWrapped
      maxHeight={maxHeight} isCollapsible={collapsibleThreshold !== undefined} collapsibleThreshold={collapsibleThreshold}
    />
  );
}

function IssueDetailCard({ payload }: { payload: TrailInspectPayload }) {
  if (payload.kind === "stream_error") {
    return (
      <Section variant="section" padding={2}>
        <VStack gap={2} width="100%">
          <HStack gap={1} vAlign="center" wrap="wrap">
            <Badge label="StreamError" variant="error" />
            <Badge label={payload.mode} variant="neutral" />
          </HStack>
          <InspectorCode code={payload.errorMessage} language="plaintext" title="Execution / API Error" maxHeight={260} />
          {payload.userPrompt && <InspectorCode code={payload.userPrompt} language="markdown" title="Triggering User Prompt" maxHeight={180} />}
        </VStack>
      </Section>
    );
  }
  if (payload.kind !== "guardrail" && payload.kind !== "tool") return null;

  const isGuard = payload.kind === "guardrail";
  const isErr = isGuard || payload.status === "error" || payload.status === "cancelled";
  return (
    <Section variant="section" padding={2}>
      <VStack gap={2} width="100%">
        <HStack hAlign="between" vAlign="center" gap={1.5} wrap="wrap">
          <HStack gap={1} vAlign="center">
            {isGuard ? (
              <>
                <Badge label={payload.guardrailKind} variant="warning" />
                <Badge label={payload.toolName} variant="error" />
              </>
            ) : (
              <>
                <Badge label={payload.toolName} variant={isErr ? "error" : "info"} />
                <Badge label={payload.status} variant={isErr ? "error" : "success"} />
                {payload.subagent && <Badge label={payload.subagent} variant="purple" />}
              </>
            )}
          </HStack>
          <HStack gap={1} vAlign="center">
            {payload.turnIndex != null && <Badge label={`Turn ${payload.turnIndex}`} variant="neutral" />}
            {payload.durationMs != null && <Badge label={formatDurationCompact(payload.durationMs)} variant="neutral" />}
          </HStack>
        </HStack>
        {isGuard ? (
          <Banner status="warning" collapsible={false} title={`${payload.guardrailKind} blocked ${payload.toolName}`} description={payload.reason} />
        ) : (
          <Text type="supporting" color="secondary">{payload.targetSummary}</Text>
        )}
        {payload.command && <InspectorCode code={payload.command} language="bash" title="Command" />}
        <InspectorCode code={payload.argsJson} language="json" title="Arguments" maxHeight={180} />
        <InspectorCode
          code={isGuard ? payload.fullOutput : (payload.output || "(No output recorded)")}
          language="plaintext"
          title={isGuard ? "Guardrail Output" : isErr ? "Full Error Output" : "Tool Output"}
          maxHeight={isGuard ? 260 : 280}
        />
      </VStack>
    </Section>
  );
}

function panelHeading(selection: TrailInspectorSelection | null): string {
  if (!selection) return "Trail Inspector";
  if (selection.mode === "prompt") return "Prompt & Context";
  if (selection.mode === "issues") return "Blocks & Errors";
  const p = selection.payload;
  if (p.kind === "prompt") return "Prompt & Context";
  if (p.kind === "guardrail") return `${p.guardrailKind} Block`;
  if (p.kind === "stream_error") return "Stream / Model Error";
  if (p.kind === "reasoning") return p.stepIndex != null ? `Turn ${p.turnIndex} · Step ${p.stepIndex}` : `Turn ${p.turnIndex} Reasoning`;
  return p.kind === "subagent" ? `Subagent: ${p.subagentType}` : `${p.toolName} Details`;
}

export function TrailInspectorPanel({ selection, turns, issues, onClose, onSelectPayload, onJumpToDiff }: TrailInspectorPanelProps) {
  const { state } = useWorkspace();
  const [promptPreview, setPromptPreview] = useState<PromptPreviewResponse | null>(null);
  const [memoryContent, setMemoryContent] = useState("");
  const [promptError, setPromptError] = useState<string | null>(null);
  const [isLoadingPrompt, setIsLoadingPrompt] = useState(false);

  const isPromptMode =
    selection?.mode === "prompt" ||
    (selection?.mode === "task" && (selection.payload.kind === "prompt" || selection.payload.kind === "subagent"));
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
    const prevPromise = apiClient.getPromptPreview
      ? apiClient.getPromptPreview(state.workspacePath, state.mode)
      : Promise.resolve(null);
    const memPromise = state.activeProjectId && apiClient.getProjectMemory
      ? apiClient.getProjectMemory(state.activeProjectId)
      : Promise.resolve(null);
    Promise.allSettled([prevPromise, memPromise]).then(([prevRes, memRes]) => {
      if (cancelled) return;
      if (prevRes.status === "fulfilled") setPromptPreview(prevRes.value);
      else setPromptError("Unable to load runtime system prompt preview.");
      setMemoryContent(memRes.status === "fulfilled" && memRes.value ? memRes.value.content : "");
      setIsLoadingPrompt(false);
    });
    return () => { cancelled = true; };
  }, [isPromptMode, state.workspacePath, state.mode, state.activeProjectId]);

  if (!selection) return null;

  const orderedTurns = focusTurnIndex != null
    ? [...turns.filter((t) => t.turnIndex === focusTurnIndex), ...turns.filter((t) => t.turnIndex !== focusTurnIndex)]
    : [...turns].reverse();

  const renderPromptSection = () => (
    <VStack gap={3} width="100%">
      <HStack gap={1} wrap="wrap" vAlign="center">
        <Badge label={`Mode: ${state.mode.toUpperCase()}`} variant="info" />
        <Badge label={`Model: ${state.settings.model || "Unconfigured"}`} variant="neutral" />
        <Badge label={`Thinking: ${state.settings.enableThinking ? "ON" : "OFF"}`} variant={state.settings.enableThinking ? "purple" : "neutral"} />
      </HStack>
      {(state.pinnedSkills.length > 0 || state.installedSkills.length > 0) && (
        <Section variant="section" padding={2}>
          <VStack gap={1.5} width="100%">
            <Text type="label" weight="semibold">Active Skills Context</Text>
            <HStack gap={1} wrap="wrap">
              {state.pinnedSkills.map((s) => <Badge key={s} label={`Pinned: ${s}`} variant="info" />)}
              {state.installedSkills.slice(0, 6).map((s) => <Badge key={`${s.scope}-${s.name}`} label={s.name} variant="neutral" />)}
            </HStack>
          </VStack>
        </Section>
      )}
      <VStack gap={1.5} width="100%">
        <Text type="label" weight="semibold">{`User Prompts (${orderedTurns.length})`}</Text>
        {orderedTurns.length > 0 ? (
          orderedTurns.map((t) => <InspectorCode key={t.assistantMessageId} code={t.userPrompt || "(Empty user message)"} language="markdown" title={`Turn ${t.turnIndex} · User Prompt`} maxHeight={200} />)
        ) : (
          <Text type="supporting" color="secondary">No user prompt sent yet. Type below to run the agent.</Text>
        )}
      </VStack>
      <VStack gap={1.5} width="100%">
        <HStack hAlign="between" vAlign="center" width="100%">
          <Text type="label" weight="semibold">Injected System Prompt</Text>
          {isLoadingPrompt && <Badge label="Loading..." variant="info" />}
        </HStack>
        {promptError && <Text type="supporting" color="secondary">{promptError}</Text>}
        <InspectorCode
          code={promptPreview?.assembled_system_prompt ?? `RunPromptMiddleware (${state.mode.toUpperCase()} mode)\nWorkspace: ${state.workspacePath}`}
          language="markdown" title="Assembled System Prompt" maxHeight={280} collapsibleThreshold={12}
        />
      </VStack>
      {(promptPreview?.repo_agents_md || memoryContent) && (
        <VStack gap={1.5} width="100%">
          <Text type="label" weight="semibold">Project Memory & Instructions</Text>
          {promptPreview?.repo_agents_md && <InspectorCode code={promptPreview.repo_agents_md} language="markdown" title="AGENTS.md" maxHeight={200} collapsibleThreshold={10} />}
          {memoryContent && <InspectorCode code={memoryContent} language="markdown" title="/memories/project/AGENTS.md" maxHeight={200} collapsibleThreshold={10} />}
        </VStack>
      )}
      {promptPreview && Object.keys(promptPreview.subagent_prompts).length > 0 && (
        <VStack gap={1.5} width="100%">
          <Text type="label" weight="semibold">Subagent System Prompts</Text>
          {Object.entries(promptPreview.subagent_prompts).map(([name, text]) => (
            <InspectorCode key={name} code={text} language="markdown" title={`subagent: ${name}`} maxHeight={200} collapsibleThreshold={8} />
          ))}
        </VStack>
      )}
    </VStack>
  );

  const renderTaskPayload = (payload: TrailInspectPayload) => {
    if (payload.kind === "prompt") return renderPromptSection();
    if (payload.kind === "guardrail" || payload.kind === "stream_error" || payload.kind === "tool") return <IssueDetailCard payload={payload} />;
    if (payload.kind === "reasoning") {
      return (
        <VStack gap={2} width="100%">
          <HStack gap={1} wrap="wrap" vAlign="center">
            <Badge label={`Turn ${payload.turnIndex}`} variant="neutral" />
            {payload.stepIndex != null && <Badge label={`Step ${payload.stepIndex}`} variant="info" />}
            {payload.subagent && <Badge label={payload.subagent} variant="purple" />}
            {payload.durationMs > 0 && <Badge label={formatDurationCompact(payload.durationMs)} variant="neutral" />}
            {payload.inputTokens + payload.outputTokens > 0 && (
              <Badge label={`${payload.inputTokens.toLocaleString()} in / ${payload.outputTokens.toLocaleString()} out tok`} variant="info" />
            )}
          </HStack>
          {payload.toolNames.length > 0 && (
            <HStack gap={1} wrap="wrap" vAlign="center">
              <Text type="supporting" color="secondary">Called tools:</Text>
              {payload.toolNames.map((t, idx) => <Badge key={`${t}-${idx}`} label={t} variant="neutral" />)}
            </HStack>
          )}
          {payload.userPrompt && <InspectorCode code={payload.userPrompt} language="markdown" title="User Prompt" maxHeight={160} />}
          <InspectorCode code={payload.thinking.trim() || "(Model did not emit separate <think> reasoning content for this turn.)"} language="markdown" title="Model Reasoning (<think>)" maxHeight={260} />
          {payload.assistantContent && <InspectorCode code={payload.assistantContent} language="markdown" title="Assistant Response" maxHeight={240} />}
        </VStack>
      );
    }

    const subPrompt = promptPreview?.subagent_prompts?.[payload.subagentType];
    return (
      <VStack gap={2} width="100%">
        <HStack gap={1} wrap="wrap" vAlign="center">
          <Badge label={`subagent: ${payload.subagentType}`} variant="purple" />
          <Badge label={payload.status} variant={payload.status === "error" ? "error" : "success"} />
          {payload.durationMs != null && <Badge label={formatDurationCompact(payload.durationMs)} variant="neutral" />}
        </HStack>
        <InspectorCode code={payload.description || "(No task description)"} language="markdown" title="Delegated Task Prompt" maxHeight={160} />
        <InspectorCode code={payload.argsJson} language="json" title="task() Arguments" maxHeight={180} />
        {subPrompt && <InspectorCode code={subPrompt} language="markdown" title={`${payload.subagentType} System Prompt`} maxHeight={180} collapsibleThreshold={6} />}
        <InspectorCode code={payload.output || "(Subagent running or returned empty output)"} language="markdown" title="Subagent Result" maxHeight={220} />
        {payload.childCalls.length > 0 && (
          <VStack gap={1} width="100%">
            <Text type="label" weight="semibold">{`Child Tool Calls (${payload.childCalls.length})`}</Text>
            <List density="compact" hasDividers={false}>
              {payload.childCalls.map((c) => (
                <ListItem
                  key={c.id} label={c.name} description={c.target}
                  onClick={() => onSelectPayload(`child-${c.id}`, {
                    kind: "tool", turnIndex: payload.turnIndex, toolName: c.name, status: c.status,
                    targetSummary: c.target, argsJson: c.argsJson || scrubArgsJson({}), output: c.output,
                    durationMs: c.durationMs, subagent: payload.subagentType,
                  })}
                  endContent={<Badge label={c.status} variant={c.status === "error" ? "error" : "success"} />}
                />
              ))}
            </List>
          </VStack>
        )}
      </VStack>
    );
  };

  const editableFilePath = selection.mode === "task" && selection.payload.kind === "tool" && selection.payload.editable && selection.payload.filePath ? selection.payload.filePath : null;

  return (
    <LayoutPanel width={400} hasDivider padding={0} isScrollable label="Trail step inspector" role="region">
      <Toolbar
        label="Trail inspector header"
        dividers={["bottom"]}
        startContent={
          <HStack gap={1.5} vAlign="center">
            <Text type="label" weight="semibold">{panelHeading(selection)}</Text>
            {selection.mode === "issues" && issues.length > 0 && <Badge label={String(issues.length)} variant="error" />}
          </HStack>
        }
        endContent={<IconButton label="Close trail inspector" variant="ghost" size="sm" icon={<Icon icon={XMarkIcon} size="sm" />} onClick={onClose} />}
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
              {issues.map((item, idx) => <IssueDetailCard key={`issue-${item.kind}-${idx}`} payload={item} />)}
            </VStack>
          )
        ) : (
          <VStack gap={2} width="100%">
            {editableFilePath && (
              <Banner
                status="info" collapsible={false} title={editableFilePath} description="Edited during this run"
                endContent={<Button label="Open Diff" variant="secondary" size="sm" onClick={() => onJumpToDiff(editableFilePath)} />}
              />
            )}
            {renderTaskPayload(selection.payload)}
          </VStack>
        )}
      </Section>
    </LayoutPanel>
  );
}
