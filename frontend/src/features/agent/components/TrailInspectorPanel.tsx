import { useEffect, useState } from "react";
import {
  Badge,
  Banner,
  Card,
  CodeBlock,
  EmptyState,
  HStack,
  Icon,
  IconButton,
  LayoutPanel,
  List,
  ListItem,
  ResizeHandle,
  Section,
  Text,
  Toolbar,
  useResizable,
  VStack,
} from "@astryxdesign/core";
import { ExclamationTriangleIcon, XMarkIcon } from "@heroicons/react/24/outline";
import type { RunMode } from "@/features/sessions";
import { agentApi } from "../api";
import { useAgentStore } from "../store";
import type { TrailInspectPayload, TurnTraceItem } from "../trace/types";
import type { PromptPreviewResponse } from "../types";
import { PromptContextView } from "./inspector/PromptContextView";
import { ReasoningDetail } from "./inspector/ReasoningDetail";
import { panelHeading, type TrailInspectorSelection } from "./inspector/shared";
import { SubagentDetail } from "./inspector/SubagentDetail";
import { ToolOrGuardDetail } from "./inspector/ToolOrGuardDetail";

export type { TrailInspectorSelection } from "./inspector/shared";

export interface TrailInspectorPanelProps {
  selection: TrailInspectorSelection | null;
  turns: readonly TurnTraceItem[];
  issues: readonly TrailInspectPayload[];
  workspacePath: string;
  activeProjectId: string | null;
  mode: RunMode;
  pinnedSkills: readonly string[];
  installedSkills: ReadonlyArray<{ scope: string; name: string }>;
  fetchProjectMemory?: (projectId: string) => Promise<{ content: string } | null>;
  onClose: () => void;
  onSelectPayload: (taskId: string, payload: TrailInspectPayload) => void;
  onJumpToDiff: (filePath: string) => void;
}

export function TrailInspectorPanel({
  selection,
  turns,
  issues,
  workspacePath,
  activeProjectId,
  mode,
  pinnedSkills,
  installedSkills,
  fetchProjectMemory,
  onClose,
  onSelectPayload,
  onJumpToDiff,
}: TrailInspectorPanelProps) {
  const settings = useAgentStore((s) => s.settings);
  const resizable = useResizable({
    defaultSize: 460,
    minSize: 360,
    maxSize: 760,
    autoSaveId: "layout.trail_inspector.width",
  });
  const [promptPreview, setPromptPreview] = useState<PromptPreviewResponse | null>(null);
  const [memoryContent, setMemoryContent] = useState("");
  const [promptError, setPromptError] = useState<string | null>(null);
  const [isLoadingPrompt, setIsLoadingPrompt] = useState(false);
  const [showRawOutput, setShowRawOutput] = useState(false);

  const isPromptMode =
    selection?.mode === "prompt" ||
    (selection?.mode === "task" &&
      (selection.payload.kind === "prompt" || selection.payload.kind === "subagent"));
  const focusTurnIndex =
    selection?.mode === "prompt"
      ? selection.focusTurnIndex
      : selection?.mode === "task" && selection.payload.kind === "prompt"
        ? selection.payload.turnIndex
        : undefined;

  useEffect(() => {
    setShowRawOutput(false);
  }, [selection]);

  useEffect(() => {
    if (!isPromptMode || !workspacePath) return;
    let cancelled = false;
    setIsLoadingPrompt(true);
    setPromptPreview(null);
    setPromptError(null);
    const prevPromise = agentApi.getPromptPreview(workspacePath, mode);
    const memPromise =
      activeProjectId && fetchProjectMemory
        ? fetchProjectMemory(activeProjectId)
        : Promise.resolve(null);
    Promise.allSettled([prevPromise, memPromise]).then(([prevRes, memRes]) => {
      if (cancelled) return;
      if (prevRes.status === "fulfilled") setPromptPreview(prevRes.value);
      else setPromptError("런타임 시스템 프롬프트 미리보기를 불러오지 못했습니다.");
      setMemoryContent(memRes.status === "fulfilled" && memRes.value ? memRes.value.content : "");
      setIsLoadingPrompt(false);
    });
    return () => {
      cancelled = true;
    };
  }, [isPromptMode, workspacePath, mode, activeProjectId, fetchProjectMemory]);

  if (!selection) return null;

  const orderedTurns =
    focusTurnIndex != null
      ? [
          ...turns.filter((t) => t.turnIndex === focusTurnIndex),
          ...turns.filter((t) => t.turnIndex !== focusTurnIndex),
        ]
      : [...turns].reverse();

  const renderPromptSection = () => (
    <PromptContextView
      mode={mode}
      modelName={settings.model}
      enableThinking={settings.enableThinking}
      workspacePath={workspacePath}
      orderedTurns={orderedTurns}
      pinnedSkills={pinnedSkills}
      installedSkills={installedSkills}
      promptPreview={promptPreview}
      memoryContent={memoryContent}
      isLoadingPrompt={isLoadingPrompt}
      promptError={promptError}
    />
  );

  const renderTaskPayload = (payload: TrailInspectPayload) => {
    if (payload.kind === "prompt") return renderPromptSection();
    if (payload.kind === "guardrail" || payload.kind === "stream_error" || payload.kind === "tool") {
      return <ToolOrGuardDetail payload={payload} onJumpToDiff={onJumpToDiff} />;
    }
    if (payload.kind === "interrupt") {
      return (
        <VStack gap={2} width="100%">
          <Banner
            status="warning"
            collapsible={false}
            title={payload.title}
            description="사용자 입력 또는 승인이 완료되면 다음 스텝을 이어서 실행합니다."
          />
          <Card variant="muted" width="100%">
            <VStack gap={1.5} width="100%">
              <Badge label="대기 중인 항목" variant="warning" />
              <Text type="body" size="sm">
                {payload.summary}
              </Text>
              {payload.command && (
                <CodeBlock
                  code={payload.command}
                  language="bash"
                  title="승인 대기 명령어"
                  size="sm"
                  isWrapped
                  width="100%"
                />
              )}
              {payload.questions && payload.questions.length > 0 && (
                <List density="compact" hasDividers={false}>
                  {payload.questions.map((q, idx) => (
                    <ListItem key={`q-${idx}`} label={`${idx + 1}. ${q}`} />
                  ))}
                </List>
              )}
            </VStack>
          </Card>
        </VStack>
      );
    }
    if (payload.kind === "reasoning") {
      return (
        <ReasoningDetail
          payload={payload}
          showRawOutput={showRawOutput}
          onToggleRawOutput={() => setShowRawOutput((p) => !p)}
          onSelectPayload={onSelectPayload}
        />
      );
    }
    return (
      <SubagentDetail
        payload={payload}
        subagentSystemPrompt={promptPreview?.subagent_prompts?.[payload.subagentType]}
        showRawOutput={showRawOutput}
        onToggleRawOutput={() => setShowRawOutput((p) => !p)}
        onSelectPayload={onSelectPayload}
      />
    );
  };

  return (
    <>
      <ResizeHandle
        resizable={resizable}
        isReversed
        hasDivider
        isAlwaysVisible
        label="Resize trail inspector"
      />
      <LayoutPanel
        resizable={resizable}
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
                title="차단되거나 실패한 작업이 없습니다"
                description="안전 가드 차단, 명령 실패, 스트림 오류가 발생하면 입력 인자와 출력 로그가 이곳에 정리됩니다."
              />
            ) : (
              <VStack gap={2} width="100%">
                {issues.map((item, idx) =>
                  item.kind === "guardrail" ||
                  item.kind === "tool" ||
                  item.kind === "stream_error" ? (
                    <ToolOrGuardDetail
                      key={`issue-${item.kind}-${idx}`}
                      payload={item}
                      onJumpToDiff={onJumpToDiff}
                    />
                  ) : null,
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
