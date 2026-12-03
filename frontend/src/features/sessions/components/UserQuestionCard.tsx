import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Button,
  Card,
  HStack,
  Icon,
  IconButton,
  Kbd,
  List,
  ListItem,
  StackItem,
  Text,
  TextInput,
  useHotkeys,
  VStack,
  type Hotkey,
} from "@astryxdesign/core";
import { QuestionMarkCircleIcon } from "@heroicons/react/20/solid";
import { useMediaQuery } from "@/shared/ui";
import type {
  PendingInterrupt,
  QuestionAnswer,
  ResumeDecision,
  UserQuestionItem,
} from "../types";

interface StepDraft {
  selectedOption: string | null;
  customText: string;
  useCustom: boolean;
}

const emptyDraft = (): StepDraft => ({ selectedOption: null, customText: "", useCustom: false });
const isInteractive = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  Boolean(
    t.closest('button, a, input, textarea, select, [role="button"], [contenteditable="true"]'),
  );

export interface UserQuestionCardProps {
  pending: PendingInterrupt;
  isStreaming: boolean;
  onResumeInterrupt: (
    decision: ResumeDecision,
    feedback?: string,
    answers?: QuestionAnswer[],
  ) => Promise<void>;
}

export function UserQuestionCard({
  pending,
  isStreaming,
  onResumeInterrupt,
}: UserQuestionCardProps) {
  const isNarrowViewport = useMediaQuery("(max-width: 560px)");
  const questions: readonly UserQuestionItem[] = useMemo(
    () =>
      Array.isArray(pending.questions) && pending.questions.length > 0
        ? pending.questions
        : [{ question: pending.summary, options: [] }],
    [pending.questions, pending.summary],
  );
  const questionSig = useMemo(
    () => questions.map((q) => `${q.question}:${q.options.length}`).join("|"),
    [questions],
  );
  const [stepIndex, setStepIndex] = useState(0);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [drafts, setDrafts] = useState<StepDraft[]>(() => questions.map(emptyDraft));
  const otherInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setStepIndex(0);
    setIsCollapsed(false);
    setDrafts(questions.map(emptyDraft));
  }, [questionSig, questions]);

  const currentQuestion = questions[stepIndex] ?? questions[0];
  const currentDraft = drafts[stepIndex] ?? emptyDraft();
  const isMultiStep = questions.length > 1;
  const isLastStep = stepIndex >= questions.length - 1;
  const answerText = currentDraft.useCustom
    ? currentDraft.customText.trim()
    : (currentDraft.selectedOption ?? "").trim();
  const canAdvance = answerText.length > 0 && !isStreaming;

  const updateCurrentDraft = useCallback(
    (updater: (prev: StepDraft) => StepDraft) =>
      setDrafts((prev) => prev.map((d, i) => (i === stepIndex ? updater(d) : d))),
    [stepIndex],
  );

  const selectOption = useCallback(
    (label: string) => updateCurrentDraft((p) => ({ ...p, selectedOption: label, useCustom: false })),
    [updateCurrentDraft],
  );

  const buildAnswersPayload = useCallback(
    (allSkipped = false): QuestionAnswer[] =>
      questions.map((item, idx) => {
        if (allSkipped) return { question: item.question, skipped: true };
        const d = drafts[idx] ?? emptyDraft();
        const custom = d.customText.trim();
        if (d.useCustom && custom) return { question: item.question, custom_text: custom, skipped: false };
        if (d.selectedOption) return { question: item.question, selected_option: d.selectedOption, skipped: false };
        return custom
          ? { question: item.question, custom_text: custom, skipped: false }
          : { question: item.question, skipped: true };
      }),
    [drafts, questions],
  );

  const handlePrimaryAction = useCallback(() => {
    if (!canAdvance) return;
    if (!isLastStep) return setStepIndex((idx) => Math.min(idx + 1, questions.length - 1));
    void onResumeInterrupt("answer", undefined, buildAnswersPayload(false));
  }, [onResumeInterrupt, buildAnswersPayload, canAdvance, isLastStep, questions.length]);

  const handleSkip = useCallback(() => {
    if (!isStreaming) void onResumeInterrupt("skip", undefined, buildAnswersPayload(true));
  }, [onResumeInterrupt, buildAnswersPayload, isStreaming]);

  const otherIndex = currentQuestion.options.length + 1;
  const shortcutsDisabled = isCollapsed || isStreaming;
  const hotkeys = useMemo(() => {
    const entries: Hotkey[] = currentQuestion.options.slice(0, 8).map((opt, idx) => ({
      keys: String(idx + 1),
      isDisabled: shortcutsDisabled,
      onPress: () => selectOption(opt.label),
    }));
    if (otherIndex <= 9) {
      entries.push({
        keys: String(otherIndex),
        isDisabled: shortcutsDisabled,
        onPress: () => {
          updateCurrentDraft((p) => ({ ...p, useCustom: true }));
          otherInputRef.current?.focus();
        },
      });
    }
    entries.push({
      keys: "mod+enter",
      allowInInputs: true,
      isDisabled: shortcutsDisabled || !canAdvance,
      onPress: handlePrimaryAction,
    });
    return entries;
  }, [
    canAdvance,
    currentQuestion.options,
    handlePrimaryAction,
    otherIndex,
    selectOption,
    shortcutsDisabled,
    updateCurrentDraft,
  ]);
  useHotkeys(hotkeys);

  useEffect(() => {
    if (shortcutsDisabled || !canAdvance) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== "Enter" ||
        e.defaultPrevented ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.shiftKey ||
        e.isComposing ||
        e.keyCode === 229 ||
        isInteractive(e.target)
      ) {
        return;
      }
      e.preventDefault();
      handlePrimaryAction();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canAdvance, handlePrimaryAction, shortcutsDisabled]);

  const otherInputCells = (
    <>
      <StackItem size="static">
        <Kbd keys={String(otherIndex)} />
      </StackItem>
      <StackItem size="fill">
        <TextInput
          ref={otherInputRef}
          label="Other (write your answer)"
          isLabelHidden
          size="sm"
          width="100%"
          value={currentDraft.customText}
          isDisabled={isStreaming}
          placeholder="Other (write your answer)"
          enterKeyHint={isLastStep ? "send" : "next"}
          hasClear
          onChange={(val) =>
            updateCurrentDraft((p) => ({
              ...p,
              customText: val,
              useCustom: val.trim().length > 0 ? true : p.selectedOption === null,
            }))
          }
          onEnter={handlePrimaryAction}
        />
      </StackItem>
    </>
  );

  const actionButtons = (
    <>
      {isMultiStep && stepIndex > 0 && (
        <Button
          label="Back"
          variant="ghost"
          size="sm"
          isDisabled={isStreaming}
          onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
        />
      )}
      <Button label="Skip" variant="ghost" size="sm" isDisabled={isStreaming} onClick={handleSkip} />
      <Button
        label={isLastStep ? "Submit" : "Next"}
        variant="primary"
        size="sm"
        isDisabled={!canAdvance}
        onClick={handlePrimaryAction}
      />
    </>
  );

  return (
    <Card padding={3} elevation="none">
      <VStack gap={1.5} width="100%">
        <HStack gap={2} vAlign="start" width="100%">
          <StackItem size="static">
            <Icon icon={QuestionMarkCircleIcon} size="md" color="secondary" />
          </StackItem>
          <StackItem size="fill">
            <Text type="body" weight="semibold">
              {currentQuestion.question}
            </Text>
          </StackItem>
          <StackItem size="static">
            <HStack gap={0.5} vAlign="center">
              {isMultiStep && (
                <Badge label={`${stepIndex + 1} / ${questions.length}`} variant="neutral" />
              )}
              <IconButton
                label={isCollapsed ? "Expand question" : "Collapse question"}
                variant="ghost"
                size="sm"
                icon={<Icon icon={isCollapsed ? "chevronRight" : "chevronDown"} />}
                onClick={() => setIsCollapsed((p) => !p)}
              />
              <IconButton
                label="Dismiss question"
                variant="ghost"
                size="sm"
                icon={<Icon icon="close" />}
                isDisabled={isStreaming}
                onClick={handleSkip}
              />
            </HStack>
          </StackItem>
        </HStack>
        {!isCollapsed && (
          <VStack gap={1.5} width="100%">
            {currentQuestion.options.length > 0 && (
              <List density="compact" edge="outset" aria-label={currentQuestion.question}>
                {currentQuestion.options.map((opt, idx) => {
                  const isSelected = !currentDraft.useCustom && currentDraft.selectedOption === opt.label;
                  const displayLabel = opt.recommended ? `(Recommended) ${opt.label}` : opt.label;
                  return (
                    <ListItem
                      key={`${idx}-${opt.label}`}
                      align="first-line"
                      isSelected={isSelected}
                      isDisabled={isStreaming}
                      startContent={<Kbd keys={String(idx + 1)} />}
                      label={
                        <Text type="body" weight={isSelected ? "semibold" : undefined}>
                          {displayLabel}
                        </Text>
                      }
                      description={
                        opt.description ? (
                          <Text type="supporting" color="secondary">
                            {opt.description}
                          </Text>
                        ) : undefined
                      }
                      endContent={isSelected ? <Icon icon="check" size="sm" /> : undefined}
                      onClick={() => selectOption(opt.label)}
                    />
                  );
                })}
              </List>
            )}
            {isNarrowViewport ? (
              <VStack gap={1.5} width="100%">
                <HStack gap={2} vAlign="center" width="100%">
                  {otherInputCells}
                </HStack>
                <HStack gap={1} vAlign="center" hAlign="end" width="100%">
                  {actionButtons}
                </HStack>
              </VStack>
            ) : (
              <HStack gap={2} vAlign="center" width="100%">
                {otherInputCells}
                <StackItem size="static">
                  <HStack gap={1} vAlign="center">
                    {actionButtons}
                  </HStack>
                </StackItem>
              </HStack>
            )}
          </VStack>
        )}
      </VStack>
    </Card>
  );
}
