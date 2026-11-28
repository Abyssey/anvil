import { useMemo, useState } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { Heading } from "@astryxdesign/core/Heading";
import { List, ListItem } from "@astryxdesign/core/List";
import { Markdown } from "@astryxdesign/core/Markdown";
import { Section } from "@astryxdesign/core/Section";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Tab, TabList } from "@astryxdesign/core/TabList";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { apiClient } from "../../api/client";
import { useWorkspace } from "../../state/workspaceContext";
import {
  buildLessonsLearnedMarkdown,
  buildTraceMermaidDiagram,
  deriveSessionTrace,
  formatDurationCompact,
  summarizeToolTarget,
} from "../../utils/sessionTrace";
import { MARKDOWN_PLUGINS } from "../markdown/markdownPlugins";

type TraceTab = "map" | "timeline" | "export";

function statusBadgeVariant(status: string): "success" | "warning" | "error" | "info" | "neutral" {
  if (status === "success") return "success";
  if (status === "error") return "error";
  if (status === "running") return "info";
  if (status === "cancelled") return "warning";
  return "neutral";
}

export function TraceDrawer() {
  const { state, actions } = useWorkspace();
  const [activeTab, setActiveTab] = useState<TraceTab>("map");
  const [reportRelPath, setReportRelPath] = useState("docs/AGENT_TRACE_LL.md");
  const [isSavingReport, setIsSavingReport] = useState(false);
  const [saveNotice, setSaveNotice] = useState<{
    status: "success" | "error";
    message: string;
  } | null>(null);

  const liveDraft = useMemo(
    () =>
      state.streamingAssistant
        ? {
            thinking: state.streamingAssistant.thinking,
            content: state.streamingAssistant.content,
            tool_calls: state.streamingAssistant.toolCalls,
            steps: state.streamingAssistant.steps ?? [],
            startedAtMs: state.streamingAssistant.startedAtMs,
          }
        : null,
    [state.streamingAssistant],
  );

  const summary = useMemo(
    () =>
      deriveSessionTrace(
        state.messages,
        liveDraft,
        state.workspacePath,
        state.turnDurationsMs,
      ),
    [state.messages, liveDraft, state.workspacePath, state.turnDurationsMs],
  );

  const mermaidMarkdown = useMemo(() => {
    const diagram = buildTraceMermaidDiagram(summary, state.mode);
    return `\`\`\`mermaid\n${diagram}\n\`\`\``;
  }, [summary, state.mode]);

  const llMarkdown = useMemo(
    () => buildLessonsLearnedMarkdown(state.activeSession, state.workspaceInfo, summary),
    [state.activeSession, state.workspaceInfo, summary],
  );

  const handleSaveReport = async () => {
    const trimmed = reportRelPath.trim();
    if (!trimmed) {
      setSaveNotice({ status: "error", message: "Enter a relative .md path inside the workspace." });
      return;
    }
    setIsSavingReport(true);
    setSaveNotice(null);
    try {
      let savedPath: string;
      if (actions.saveTraceReport) {
        savedPath = await actions.saveTraceReport(trimmed, llMarkdown);
      } else {
        const res = await apiClient.saveTraceReport(state.workspacePath, trimmed, llMarkdown);
        savedPath = res.saved_path;
      }
      setSaveNotice({ status: "success", message: `Saved L&L trace report to ${savedPath}` });
    } catch (err) {
      setSaveNotice({
        status: "error",
        message: err instanceof Error ? err.message : "Failed to save trace report",
      });
    } finally {
      setIsSavingReport(false);
    }
  };

  const { totals } = summary;
  const totalTokens = totals.inputTokens + totals.outputTokens;

  return (
    <VStack gap={3} padding={3}>
      <TabList
        role="tablist"
        value={activeTab}
        onChange={(val) => setActiveTab(val as TraceTab)}
        size="sm"
        hasDivider
      >
        <Tab
          value="map"
          label="Map"
          endContent={
            summary.modules.length > 0 ? (
              <Badge label={String(summary.modules.length)} variant="neutral" />
            ) : undefined
          }
        />
        <Tab
          value="timeline"
          label="Timeline"
          endContent={
            totals.modelSteps > 0 ? (
              <Badge label={String(totals.modelSteps)} variant="neutral" />
            ) : undefined
          }
        />
        <Tab value="export" label="L&L Export" />
      </TabList>

      <Section variant="muted" padding={2}>
        <HStack gap={1.5} wrap="wrap" vAlign="center">
          <StatusDot
            variant={summary.isStreaming ? "accent" : "neutral"}
            label={summary.isStreaming ? "Agent running" : "Idle"}
            isPulsing={summary.isStreaming}
          />
          <Badge label={`${totals.turnCount} turns · ${totals.modelSteps} steps`} variant="neutral" />
          <Badge label={formatDurationCompact(totals.totalDurationMs)} variant="neutral" />
          {totalTokens > 0 && (
            <Badge
              label={`${totals.inputTokens.toLocaleString()} in / ${totals.outputTokens.toLocaleString()} out tok`}
              variant="info"
            />
          )}
          <Badge
            label={`${totals.filesRead} read · ${totals.filesEdited} edited`}
            variant={totals.filesEdited > 0 ? "success" : "neutral"}
          />
          {totals.subagentRuns > 0 && (
            <Badge label={`${totals.subagentRuns} subagent`} variant="purple" />
          )}
          {totals.guardrailBlocks > 0 && (
            <Badge label={`${totals.guardrailBlocks} guardrail`} variant="warning" />
          )}
        </HStack>
      </Section>

      {summary.turns.length === 0 ? (
        <Section variant="transparent" padding={3}>
          <Text type="supporting" color="secondary">
            Send a prompt in Ask, Plan, or Auto mode to watch live module activity, model inference
            steps, subagent delegations, and guardrail interventions here.
          </Text>
        </Section>
      ) : activeTab === "map" ? (
        <VStack gap={3}>
          <Section variant="section" padding={2}>
            <VStack gap={2}>
              <Heading level={4}>Live Runtime & Module Map</Heading>
              <Markdown density="compact" plugins={MARKDOWN_PLUGINS}>
                {mermaidMarkdown}
              </Markdown>
            </VStack>
          </Section>

          <VStack gap={2}>
            <Heading level={4}>Workspace Module Trail</Heading>
            {summary.modules.length > 0 ? (
              summary.modules.map((mod) => (
                <Section key={mod.module} variant="section" padding={2}>
                  <Collapsible
                    defaultIsOpen
                    trigger={
                      <HStack gap={1.5} vAlign="center" wrap="wrap">
                        {mod.isActiveNow && (
                          <StatusDot variant="accent" label="Active now" isPulsing />
                        )}
                        <Text type="label" weight="semibold">
                          {mod.module}
                        </Text>
                        {mod.reads + mod.searches > 0 && (
                          <Badge label={`${mod.reads + mod.searches} read`} variant="neutral" />
                        )}
                        {mod.edits > 0 && (
                          <Badge label={`${mod.edits} edited`} variant="success" />
                        )}
                        {mod.blocks > 0 && (
                          <Badge label={`${mod.blocks} blocked`} variant="warning" />
                        )}
                      </HStack>
                    }
                  >
                    <List density="compact" hasDividers={false}>
                      {mod.files.map((file) => {
                        const fileName = file.path.split("/").pop() ?? file.path;
                        return (
                          <ListItem
                            key={file.path}
                            label={fileName}
                            description={file.path !== fileName ? file.path : undefined}
                            endContent={
                              <HStack gap={1} vAlign="center">
                                {file.reads + file.searches > 0 && (
                                  <Badge
                                    label={`R:${file.reads + file.searches}`}
                                    variant="neutral"
                                  />
                                )}
                                {file.edits > 0 && (
                                  <Badge label={`W:${file.edits}`} variant="success" />
                                )}
                                {file.blocks > 0 && (
                                  <Badge label={`B:${file.blocks}`} variant="warning" />
                                )}
                              </HStack>
                            }
                            onClick={
                              file.edits > 0
                                ? () => void actions.jumpToDiffHunk(file.path)
                                : undefined
                            }
                          />
                        );
                      })}
                    </List>
                  </Collapsible>
                </Section>
              ))
            ) : (
              <Text type="supporting" color="secondary">
                No workspace files inspected or modified yet in this session.
              </Text>
            )}
          </VStack>
        </VStack>
      ) : activeTab === "timeline" ? (
        <VStack gap={3}>
          {summary.turns.map((turn) => (
            <Section key={turn.assistantMessageId} variant="section" padding={3}>
              <VStack gap={2}>
                <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
                  <HStack gap={1.5} vAlign="center">
                    {turn.isStreaming && (
                      <StatusDot variant="accent" label="Streaming turn" isPulsing />
                    )}
                    <Heading level={4}>{`Turn ${turn.turnIndex}`}</Heading>
                    <Badge label={formatDurationCompact(turn.durationMs)} variant="neutral" />
                  </HStack>
                  <HStack gap={1} vAlign="center" wrap="wrap">
                    {turn.inputTokens + turn.outputTokens > 0 && (
                      <Badge
                        label={`${turn.inputTokens.toLocaleString()} in / ${turn.outputTokens.toLocaleString()} out`}
                        variant="info"
                      />
                    )}
                    {turn.verificationStamp === "passed" && (
                      <Badge label="Verified" variant="success" />
                    )}
                    {turn.verificationStamp === "failed" && (
                      <Badge label="Checks failed" variant="error" />
                    )}
                  </HStack>
                </HStack>

                {turn.userPrompt && (
                  <Text type="supporting" color="secondary" maxLines={2}>
                    {turn.userPrompt}
                  </Text>
                )}

                {turn.steps.length > 0 && (
                  <VStack gap={1}>
                    <Text type="label" weight="semibold">
                      Model Inference Steps
                    </Text>
                    <List density="compact" hasDividers={false}>
                      {turn.steps.map((step) => {
                        const toolsLabel =
                          step.tool_names.length > 0
                            ? step.tool_names.join(", ")
                            : "final response";
                        const prefix = step.subagent ? `[${step.subagent}] ` : "";
                        const tokDesc =
                          step.input_tokens + step.output_tokens > 0
                            ? `${step.input_tokens} in / ${step.output_tokens} out tok`
                            : undefined;
                        return (
                          <ListItem
                            key={`${turn.turnIndex}-step-${step.step_index}`}
                            label={`${prefix}Step ${step.step_index} → ${toolsLabel}`}
                            description={tokDesc}
                            endContent={
                              <HStack gap={1} vAlign="center">
                                {step.has_thinking && <Badge label="think" variant="purple" />}
                                <Badge
                                  label={formatDurationCompact(step.duration_ms)}
                                  variant="neutral"
                                />
                              </HStack>
                            }
                          />
                        );
                      })}
                    </List>
                  </VStack>
                )}

                {turn.rootTools.length > 0 && (
                  <VStack gap={1}>
                    <Text type="label" weight="semibold">
                      Tool & Subagent Execution
                    </Text>
                    <List density="compact" hasDividers={false}>
                      {turn.rootTools.map((node) => (
                        <VStack key={node.record.id || `${node.record.name}-${node.targetSummary}`} gap={0.5}>
                          <ListItem
                            label={node.record.name}
                            description={node.targetSummary}
                            endContent={
                              <HStack gap={1} vAlign="center">
                                {node.record.duration_ms != null && (
                                  <Badge
                                    label={formatDurationCompact(node.record.duration_ms)}
                                    variant="neutral"
                                  />
                                )}
                                <Badge
                                  label={node.record.status}
                                  variant={statusBadgeVariant(node.record.status)}
                                />
                              </HStack>
                            }
                          />
                          {node.children.map((child) => (
                            <ListItem
                              key={child.id}
                              label={`↳ ${child.subagent ?? "subagent"}: ${child.name}`}
                              description={summarizeToolTarget(child, state.workspacePath)}
                              endContent={
                                <HStack gap={1} vAlign="center">
                                  {child.duration_ms != null && (
                                    <Badge
                                      label={formatDurationCompact(child.duration_ms)}
                                      variant="neutral"
                                    />
                                  )}
                                  <Badge
                                    label={child.status}
                                    variant={statusBadgeVariant(child.status)}
                                  />
                                </HStack>
                              }
                            />
                          ))}
                        </VStack>
                      ))}
                    </List>
                  </VStack>
                )}

                {turn.guardrails.map((g, idx) => (
                  <Banner
                    key={`${turn.turnIndex}-guard-${idx}`}
                    status="warning"
                    collapsible={false}
                    title={`${g.kind} intercepted ${g.toolName}`}
                    description={g.reason}
                  />
                ))}
              </VStack>
            </Section>
          ))}
        </VStack>
      ) : (
        <VStack gap={3}>
          <Text type="supporting" color="secondary">
            Export a secret-redacted Markdown summary with the Mermaid flow map, module heatmap,
            and step/guardrail breakdown for L&L documentation.
          </Text>

          <HStack gap={2} vAlign="end" width="100%">
            <StackItem size="fill">
              <TextInput
                label="Workspace Markdown path"
                width="100%"
                value={reportRelPath}
                onChange={(val) => {
                  setReportRelPath(val);
                  if (saveNotice) setSaveNotice(null);
                }}
                onEnter={() => void handleSaveReport()}
                placeholder="docs/AGENT_TRACE_LL.md"
              />
            </StackItem>
            <StackItem size="static">
              <Button
                label="Save Report"
                variant="primary"
                size="md"
                isLoading={isSavingReport}
                isDisabled={!state.workspacePath || !reportRelPath.trim()}
                onClick={() => void handleSaveReport()}
              />
            </StackItem>
          </HStack>

          {saveNotice && (
            <Banner status={saveNotice.status} collapsible={false} title={saveNotice.message} />
          )}

          <CodeBlock code={llMarkdown} language="markdown" width="100%" maxHeight={420} isWrapped />
        </VStack>
      )}
    </VStack>
  );
}
