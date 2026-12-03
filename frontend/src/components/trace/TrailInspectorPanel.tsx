import { useEffect, useState } from "react";
import {
  Badge, Banner, Button, Card, CodeBlock, Collapsible, EmptyState, HStack, Icon, IconButton,
  LayoutPanel, List, ListItem, Markdown, ResizeHandle, Section, StackItem, Text, Toolbar, useResizable, VStack,
} from "@astryxdesign/core";
import { ExclamationTriangleIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { apiClient } from "../../api/client";
import type { PromptPreviewResponse } from "../../api/types";
import { useWorkspace } from "../../state/workspaceContext";
import type { TrailInspectPayload, TrailKeyValue } from "../../utils/agenttrailGraph";
import { inferCodeLanguage } from "../../utils/codeLanguage";
import { formatDurationCompact, scrubArgsJson, type TurnTraceItem } from "../../utils/sessionTrace";
import { MARKDOWN_PLUGINS } from "../markdown/markdownPlugins";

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

const STATUS_LABEL: Record<string, { text: string; variant: "success" | "error" | "warning" | "info" | "neutral" }> = {
  success: { text: "성공", variant: "success" },
  running: { text: "실행 중", variant: "info" },
  pending: { text: "대기 중", variant: "neutral" },
  error: { text: "실패", variant: "error" },
  cancelled: { text: "취소됨", variant: "warning" },
};

function statusBadge(status: string) {
  const s = STATUS_LABEL[status] ?? { text: status, variant: "neutral" as const };
  return <Badge label={s.text} variant={s.variant} />;
}

function KeyValueRows({ items }: { items: readonly TrailKeyValue[] }) {
  if (items.length === 0) return null;
  return (
    <VStack gap={1} width="100%">
      {items.map((it, idx) => (
        <HStack key={`${it.label}-${idx}`} gap={2} vAlign="start" width="100%" wrap="wrap">
          <StackItem size="static"><Text type="supporting" color="secondary">{`${it.label}:`}</Text></StackItem>
          <StackItem size="fill"><Text type="body" size="sm" weight={it.code ? "semibold" : undefined}>{it.value}</Text></StackItem>
        </HStack>
      ))}
    </VStack>
  );
}

function RawJsonDisclosure({ json, label = "원문 인자 (Raw JSON) 보기" }: { json: string; label?: string }) {
  if (!json || json === "{}") return null;
  return (
    <Collapsible defaultIsOpen={false} chevronPosition="start" trigger={<Text type="supporting" color="secondary">{label}</Text>}>
      <CodeBlock code={json} language="json" size="sm" isWrapped maxHeight={200} width="100%" />
    </Collapsible>
  );
}

function ToolOrGuardDetail({
  payload, onJumpToDiff,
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
            <Text type="body" size="sm">{payload.userPrompt || "(사용자 프롬프트 없음)"}</Text>
          </VStack>
        </Card>
        <Card variant="muted" width="100%">
          <VStack gap={1.5} width="100%">
            <HStack gap={1} vAlign="center">
              <Badge label="2. 오류 출력 (Output)" variant="error" />
              <Badge label="실행 중단" variant="error" />
            </HStack>
            <CodeBlock code={payload.errorMessage} language="plaintext" title="오류 메시지" size="sm" isWrapped maxHeight={280} width="100%" />
          </VStack>
        </Card>
      </VStack>
    );
  }

  const isGuard = payload.kind === "guardrail";
  const inputItems = payload.inputItems ?? [];
  const editFp = payload.kind === "tool" && payload.editable && payload.filePath ? payload.filePath : null;

  return (
    <VStack gap={2} width="100%">
      <HStack hAlign="between" vAlign="center" gap={1.5} wrap="wrap" width="100%">
        <HStack gap={1} vAlign="center" wrap="wrap">
          <Badge label={payload.toolName} variant={isGuard ? "warning" : "info"} />
          {isGuard ? <Badge label={`${payload.guardrailKind} 차단`} variant="error" /> : statusBadge(payload.status)}
          {!isGuard && payload.subagent && <Badge label={payload.subagent} variant="purple" />}
        </HStack>
        <HStack gap={1} vAlign="center">
          {payload.turnIndex != null && <Badge label={`Turn ${payload.turnIndex}`} variant="neutral" />}
          {payload.durationMs != null && <Badge label={formatDurationCompact(payload.durationMs)} variant="neutral" />}
          {editFp && <Button label="Diff 열기" variant="secondary" size="sm" onClick={() => onJumpToDiff(editFp)} />}
        </HStack>
      </HStack>

      <Card variant="muted" width="100%">
        <VStack gap={2} width="100%">
          <Badge label="1. 입력 (Input)" variant="neutral" />
          {inputItems.length > 0 ? (
            <KeyValueRows items={inputItems} />
          ) : (
            <Text type="supporting" color="secondary">{isGuard ? payload.toolName : payload.targetSummary}</Text>
          )}
          {!isGuard && payload.diffPreview && (
            <CodeBlock
              code={payload.diffPreview}
              language={payload.filePath ? inferCodeLanguage(payload.filePath) : "plaintext"}
              title="수정 코드 비교 (- 이전 / + 변경)"
              isDiff hasLineNumbers size="sm" maxHeight={260} width="100%"
            />
          )}
          {!isGuard && !payload.diffPreview && payload.writtenContent && (
            <CodeBlock
              code={payload.writtenContent}
              language={payload.outputLanguage ?? "plaintext"}
              title="작성 파일 내용"
              hasLineNumbers size="sm" maxHeight={220} width="100%"
            />
          )}
          {payload.command && (
            <CodeBlock code={payload.command} language="bash" title="실행 명령어" size="sm" isWrapped maxHeight={140} width="100%" />
          )}
          <RawJsonDisclosure json={payload.argsJson} />
        </VStack>
      </Card>

      <Card variant="muted" width="100%">
        <VStack gap={2} width="100%">
          <HStack hAlign="between" vAlign="center" width="100%">
            <Badge label="2. 출력 (Output)" variant={isGuard || (!isGuard && payload.status === "error") ? "error" : "success"} />
            {!isGuard && statusBadge(payload.status)}
          </HStack>
          {isGuard && (
            <Banner status="warning" collapsible={false} title={`${payload.guardrailKind} 안전 가드 작동`} description={payload.reason} />
          )}
          <CodeBlock
            code={
              isGuard
                ? payload.fullOutput
                : (payload.output || (payload.status === "running" ? "현재 도구를 실행하고 있습니다..." : "(반환된 출력 텍스트 없음)"))
            }
            language={isGuard ? "plaintext" : (payload.outputLanguage ?? "plaintext")}
            title={isGuard ? "차단 상세 로그" : payload.status === "error" ? "오류 출력" : "실행 결과"}
            size="sm" isWrapped maxHeight={300} width="100%"
          />
        </VStack>
      </Card>
    </VStack>
  );
}

function panelHeading(selection: TrailInspectorSelection | null): string {
  if (!selection) return "상세 정보";
  if (selection.mode === "prompt") return "프롬프트 및 컨텍스트";
  if (selection.mode === "issues") return "차단 및 오류 내역";
  const p = selection.payload;
  if (p.kind === "prompt") return p.turnIndex ? `Turn ${p.turnIndex} · 요청 프롬프트` : "프롬프트 및 컨텍스트";
  if (p.kind === "guardrail") return `${p.guardrailKind} 차단 상세`;
  if (p.kind === "stream_error") return "실행 오류 상세";
  if (p.kind === "interrupt") return p.title;
  if (p.kind === "reasoning") return p.stepTitle ?? (p.stepIndex != null ? `Turn ${p.turnIndex} · Step ${p.stepIndex}` : `Turn ${p.turnIndex} 응답`);
  return p.kind === "subagent" ? `서브에이전트 · ${p.subagentType}` : `도구 실행 · ${p.toolName}`;
}

export function TrailInspectorPanel({ selection, turns, issues, onClose, onSelectPayload, onJumpToDiff }: TrailInspectorPanelProps) {
  const { state } = useWorkspace();
  const resizable = useResizable({ defaultSize: 460, minSize: 360, maxSize: 760, autoSaveId: "layout.trail_inspector.width" });
  const [promptPreview, setPromptPreview] = useState<PromptPreviewResponse | null>(null);
  const [memoryContent, setMemoryContent] = useState("");
  const [promptError, setPromptError] = useState<string | null>(null);
  const [isLoadingPrompt, setIsLoadingPrompt] = useState(false);
  const [showRawOutput, setShowRawOutput] = useState(false);

  const isPromptMode =
    selection?.mode === "prompt" ||
    (selection?.mode === "task" && (selection.payload.kind === "prompt" || selection.payload.kind === "subagent"));
  const focusTurnIndex =
    selection?.mode === "prompt"
      ? selection.focusTurnIndex
      : selection?.mode === "task" && selection.payload.kind === "prompt"
        ? selection.payload.turnIndex
        : undefined;

  useEffect(() => { setShowRawOutput(false); }, [selection]);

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
      else setPromptError("런타임 시스템 프롬프트 미리보기를 불러오지 못했습니다.");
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
        <Badge label={`모드: ${state.mode.toUpperCase()}`} variant="info" />
        <Badge label={`모델: ${state.settings.model || "미설정"}`} variant="neutral" />
        <Badge label={`Thinking: ${state.settings.enableThinking ? "ON" : "OFF"}`} variant={state.settings.enableThinking ? "purple" : "neutral"} />
      </HStack>
      <Card variant="muted" width="100%">
        <VStack gap={1.5} width="100%">
          <Badge label={`1. 사용자 요청 프롬프트 (${orderedTurns.length})`} variant="neutral" />
          {orderedTurns.length > 0 ? (
            orderedTurns.map((t) => (
              <CodeBlock key={t.assistantMessageId} code={t.userPrompt || "(빈 메시지)"} language="markdown" title={`Turn ${t.turnIndex} · 사용자 입력`} size="sm" isWrapped maxHeight={180} width="100%" />
            ))
          ) : (
            <Text type="supporting" color="secondary">아직 전송된 프롬프트가 없습니다.</Text>
          )}
        </VStack>
      </Card>
      {(state.pinnedSkills.length > 0 || state.installedSkills.length > 0) && (
        <Card variant="muted" width="100%">
          <VStack gap={1.5} width="100%">
            <Text type="label" weight="semibold">활성 스킬 컨텍스트</Text>
            <HStack gap={1} wrap="wrap">
              {state.pinnedSkills.map((s) => <Badge key={s} label={`고정: /${s}`} variant="purple" />)}
              {state.installedSkills.slice(0, 6).map((s) => <Badge key={`${s.scope}-${s.name}`} label={s.name} variant="neutral" />)}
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
          {promptError && <Text type="supporting" color="secondary">{promptError}</Text>}
          <CodeBlock
            code={promptPreview?.assembled_system_prompt ?? `RunPromptMiddleware (${state.mode.toUpperCase()} mode)\nWorkspace: ${state.workspacePath}`}
            language="markdown" title="Assembled System Prompt" size="sm" isWrapped maxHeight={260} isCollapsible collapsibleThreshold={12} width="100%"
          />
        </VStack>
      </Card>
      {(promptPreview?.repo_agents_md || memoryContent) && (
        <VStack gap={1.5} width="100%">
          <Text type="label" weight="semibold">프로젝트 메모리 및 규칙</Text>
          {promptPreview?.repo_agents_md && <CodeBlock code={promptPreview.repo_agents_md} language="markdown" title="AGENTS.md" size="sm" isWrapped maxHeight={180} isCollapsible collapsibleThreshold={10} width="100%" />}
          {memoryContent && <CodeBlock code={memoryContent} language="markdown" title="/memories/project/AGENTS.md" size="sm" isWrapped maxHeight={180} isCollapsible collapsibleThreshold={10} width="100%" />}
        </VStack>
      )}
      {promptPreview && Object.keys(promptPreview.subagent_prompts).length > 0 && (
        <VStack gap={1.5} width="100%">
          <Text type="label" weight="semibold">서브에이전트 시스템 프롬프트</Text>
          {Object.entries(promptPreview.subagent_prompts).map(([name, text]) => (
            <CodeBlock key={name} code={text} language="markdown" title={`subagent: ${name}`} size="sm" isWrapped maxHeight={180} isCollapsible collapsibleThreshold={8} width="100%" />
          ))}
        </VStack>
      )}
    </VStack>
  );

  const renderTaskPayload = (payload: TrailInspectPayload) => {
    if (payload.kind === "prompt") return renderPromptSection();
    if (payload.kind === "guardrail" || payload.kind === "stream_error" || payload.kind === "tool") {
      return <ToolOrGuardDetail payload={payload} onJumpToDiff={onJumpToDiff} />;
    }
    if (payload.kind === "interrupt") {
      return (
        <VStack gap={2} width="100%">
          <Banner status="warning" collapsible={false} title={payload.title} description="사용자 입력 또는 승인이 완료되면 다음 스텝을 이어서 실행합니다." />
          <Card variant="muted" width="100%">
            <VStack gap={1.5} width="100%">
              <Badge label="대기 중인 항목" variant="warning" />
              <Text type="body" size="sm">{payload.summary}</Text>
              {payload.command && <CodeBlock code={payload.command} language="bash" title="승인 대기 명령어" size="sm" isWrapped width="100%" />}
              {payload.questions && payload.questions.length > 0 && (
                <List density="compact" hasDividers={false}>
                  {payload.questions.map((q, idx) => <ListItem key={`q-${idx}`} label={`${idx + 1}. ${q}`} />)}
                </List>
              )}
            </VStack>
          </Card>
        </VStack>
      );
    }
    if (payload.kind === "reasoning") {
      const called = payload.calledTools ?? [];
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

          <Card variant="muted" width="100%">
            <VStack gap={1.5} width="100%">
              <Badge label="1. 입력 컨텍스트 (Input)" variant="neutral" />
              <Text type="body" size="sm">{payload.userPrompt || "(사용자 프롬프트 없음)"}</Text>
            </VStack>
          </Card>

          <Card variant="muted" width="100%">
            <VStack gap={1.5} width="100%">
              <Badge label="2. 추론 과정 (<think>)" variant="purple" />
              {payload.thinking.trim() ? (
                <Markdown contentWidth="100%" density="compact" isStreaming={payload.isStreaming} plugins={MARKDOWN_PLUGINS}>
                  {payload.thinking}
                </Markdown>
              ) : (
                <Text type="supporting" color="secondary">
                  {payload.isStreaming ? "모델 추론 토큰을 수신하고 있습니다..." : "(별도 <think> 추론 블록 없이 바로 실행되었습니다)"}
                </Text>
              )}
            </VStack>
          </Card>

          <Card variant="muted" width="100%">
            <VStack gap={1.5} width="100%">
              <HStack hAlign="between" vAlign="center" width="100%">
                <Badge label="3. 출력 결정 (Output)" variant="success" />
                {payload.assistantContent && called.length === 0 && (
                  <Button label={showRawOutput ? "렌더링 보기" : "원문 보기"} variant="ghost" size="sm" onClick={() => setShowRawOutput((p) => !p)} />
                )}
              </HStack>
              {called.length > 0 ? (
                <VStack gap={1} width="100%">
                  <Text type="supporting" color="secondary">{`호출한 도구 (${called.length}건) — 항목을 클릭하면 입출력 상세로 이동합니다.`}</Text>
                  <List density="compact" hasDividers={false}>
                    {called.map((ct, idx) => (
                      <ListItem
                        key={ct.id || `${ct.name}-${idx}`}
                        label={ct.name}
                        description={ct.target}
                        onClick={ct.inspect ? () => onSelectPayload(`drill-${ct.id || idx}`, ct.inspect as TrailInspectPayload) : undefined}
                        endContent={
                          <HStack gap={1} vAlign="center">
                            {ct.durationMs != null && <Badge label={formatDurationCompact(ct.durationMs)} variant="neutral" />}
                            {statusBadge(ct.status)}
                          </HStack>
                        }
                      />
                    ))}
                  </List>
                </VStack>
              ) : payload.assistantContent.trim() ? (
                showRawOutput ? (
                  <CodeBlock code={payload.assistantContent} language="markdown" size="sm" isWrapped maxHeight={320} width="100%" />
                ) : (
                  <Markdown contentWidth="100%" density="compact" isStreaming={payload.isStreaming} plugins={MARKDOWN_PLUGINS}>
                    {payload.assistantContent}
                  </Markdown>
                )
              ) : (
                <Text type="supporting" color="secondary">
                  {payload.isStreaming ? "다음 실행 도구를 결정하는 중입니다..." : `호출 도구: ${payload.toolNames.join(", ") || "(없음)"}`}
                </Text>
              )}
            </VStack>
          </Card>
        </VStack>
      );
    }

    const subPrompt = promptPreview?.subagent_prompts?.[payload.subagentType];
    return (
      <VStack gap={2} width="100%">
        <HStack gap={1} wrap="wrap" vAlign="center">
          <Badge label={`서브에이전트: ${payload.subagentType}`} variant="purple" />
          {statusBadge(payload.status)}
          {payload.durationMs != null && <Badge label={formatDurationCompact(payload.durationMs)} variant="neutral" />}
        </HStack>

        <Card variant="muted" width="100%">
          <VStack gap={1.5} width="100%">
            <Badge label="1. 입력 지시문 (Input)" variant="neutral" />
            <Text type="body" size="sm" weight="semibold">{payload.description || "(설명 없음)"}</Text>
            {payload.promptText && payload.promptText !== payload.description && (
              <CodeBlock code={payload.promptText} language="markdown" title="상세 위임 프롬프트" size="sm" isWrapped maxHeight={180} width="100%" />
            )}
            {subPrompt && (
              <Collapsible defaultIsOpen={false} chevronPosition="start" trigger={<Text type="supporting" color="secondary">{`${payload.subagentType} 시스템 프롬프트 보기`}</Text>}>
                <CodeBlock code={subPrompt} language="markdown" size="sm" isWrapped maxHeight={160} width="100%" />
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
                    onClick={() => onSelectPayload(`child-${c.id}`, {
                      kind: "tool", turnIndex: payload.turnIndex, toolName: c.name, status: c.status,
                      targetSummary: c.target, argsJson: c.argsJson || scrubArgsJson({}), output: c.output,
                      durationMs: c.durationMs, subagent: payload.subagentType,
                    })}
                    endContent={
                      <HStack gap={1} vAlign="center">
                        {c.durationMs != null && <Badge label={formatDurationCompact(c.durationMs)} variant="neutral" />}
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
              <Badge label="3. 출력 리포트 (Output)" variant={payload.status === "error" ? "error" : "success"} />
              {payload.output.trim() && (
                <Button label={showRawOutput ? "렌더링 보기" : "원문 보기"} variant="ghost" size="sm" onClick={() => setShowRawOutput((p) => !p)} />
              )}
            </HStack>
            {payload.output.trim() ? (
              showRawOutput ? (
                <CodeBlock code={payload.output} language="markdown" size="sm" isWrapped maxHeight={300} width="100%" />
              ) : (
                <Markdown contentWidth="100%" density="compact" plugins={MARKDOWN_PLUGINS}>{payload.output}</Markdown>
              )
            ) : (
              <Text type="supporting" color="secondary">
                {payload.status === "running" ? "서브에이전트가 코드베이스를 탐색 중입니다..." : "(반환된 리포트 없음)"}
              </Text>
            )}
          </VStack>
        </Card>
      </VStack>
    );
  };

  return (
    <>
      <ResizeHandle resizable={resizable} isReversed hasDivider isAlwaysVisible label="Resize trail inspector" />
      <LayoutPanel resizable={resizable} padding={0} isScrollable label="Trail step inspector" role="region">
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
                title="차단되거나 실패한 작업이 없습니다"
                description="안전 가드 차단, 명령 실패, 스트림 오류가 발생하면 입력 인자와 출력 로그가 이곳에 정리됩니다."
              />
            ) : (
              <VStack gap={2} width="100%">
                {issues.map((item, idx) =>
                  (item.kind === "guardrail" || item.kind === "tool" || item.kind === "stream_error")
                    ? <ToolOrGuardDetail key={`issue-${item.kind}-${idx}`} payload={item} onJumpToDiff={onJumpToDiff} />
                    : null,
                )}
              </VStack>
            )
          ) : (
            renderTaskPayload(selection.payload)
          )}
        </Section>
      </LayoutPanel>
    </>
  );
}
