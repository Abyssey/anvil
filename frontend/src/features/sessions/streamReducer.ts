import type {
  ChatMessage,
  MessageAttachment,
  ModelStepMetric,
  QuestionAnswer,
  QueuedPrompt,
  ResumeDecision,
  StreamEvent,
  StreamingAssistantDraft,
  ToolCallRecord,
  UserQuestionItem,
} from "./types";

export const createInitialStreamingState = (startedAtMs: number): StreamingAssistantDraft => ({
  content: "",
  thinking: "",
  toolCalls: [],
  steps: [],
  stepThinkingCursor: 0,
  startedAtMs,
  textSplitAfterIndices: [],
  hasTrailingAssistantText: false,
});

export function applyStreamDeltas(
  draft: StreamingAssistantDraft | null,
  contentDelta: string,
  thinkingDelta: string,
): StreamingAssistantDraft | null {
  if (!draft || (!contentDelta && !thinkingDelta)) return draft;
  const meaningful = contentDelta.trim().length > 0;
  const splits = draft.textSplitAfterIndices ?? [];
  const recordSplit =
    meaningful && draft.toolCalls.length > 0 && splits[splits.length - 1] !== draft.toolCalls.length;
  return {
    ...draft,
    ...(contentDelta
      ? {
          content: draft.content + contentDelta,
          textSplitAfterIndices: recordSplit ? [...splits, draft.toolCalls.length] : splits,
          hasTrailingAssistantText: Boolean(draft.hasTrailingAssistantText) || meaningful,
        }
      : {}),
    ...(thinkingDelta ? { thinking: draft.thinking + thinkingDelta } : {}),
  };
}

export function applyStreamEvent(
  draft: StreamingAssistantDraft | null,
  event: StreamEvent,
  options?: { nowMs?: number; toolStartedAt?: Map<string, number> },
): StreamingAssistantDraft | null {
  const { event: kind, data: d } = event;
  const nowMs = options?.nowMs ?? Date.now();
  const toolStartedAt = options?.toolStartedAt;

  if (kind === "steer_applied") {
    return createInitialStreamingState(nowMs);
  }
  if (!draft) return draft;

  switch (kind) {
    case "thinking":
      return { ...draft, thinking: draft.thinking + String(d.text ?? "") };

    case "model_step": {
      const serverThk = typeof d.thinking === "string" ? d.thinking : "";
      const slicedThk = draft.thinking.slice(draft.stepThinkingCursor ?? 0).trim();
      const stepThk = serverThk || slicedThk;
      const metric: ModelStepMetric = {
        step_index: typeof d.step_index === "number" ? d.step_index : 1,
        duration_ms: typeof d.duration_ms === "number" ? d.duration_ms : 0,
        input_tokens: typeof d.input_tokens === "number" ? d.input_tokens : 0,
        output_tokens: typeof d.output_tokens === "number" ? d.output_tokens : 0,
        has_thinking: Boolean(d.has_thinking) || stepThk.length > 0,
        thinking: stepThk || undefined,
        tool_names: Array.isArray(d.tool_names) ? d.tool_names.map(String) : [],
        tool_call_ids: Array.isArray(d.tool_call_ids) ? d.tool_call_ids.map(String) : [],
        subagent: typeof d.subagent === "string" ? d.subagent : null,
      };
      return {
        ...draft,
        stepThinkingCursor: draft.thinking.length,
        steps: [...(draft.steps ?? []), metric],
      };
    }

    case "token": {
      const delta = String(d.text ?? "");
      const meaningful = delta.trim().length > 0;
      const splits = draft.textSplitAfterIndices ?? [];
      const recordSplit =
        meaningful && draft.toolCalls.length > 0 && splits[splits.length - 1] !== draft.toolCalls.length;
      return {
        ...draft,
        content: draft.content + delta,
        textSplitAfterIndices: recordSplit ? [...splits, draft.toolCalls.length] : splits,
        hasTrailingAssistantText: Boolean(draft.hasTrailingAssistantText) || meaningful,
      };
    }

    case "tool_start": {
      const id = String(d.id ?? "");
      if (id && toolStartedAt) toolStartedAt.set(id, nowMs);
      const rec: ToolCallRecord = {
        id,
        name: String(d.name ?? ""),
        args: typeof d.args === "object" && d.args !== null ? (d.args as Record<string, unknown>) : {},
        output: "",
        status: "running",
        subagent: typeof d.subagent === "string" ? d.subagent : null,
        parent_id: typeof d.parent_id === "string" ? d.parent_id : null,
        duration_ms: null,
      };
      return {
        ...draft,
        toolCalls: [...draft.toolCalls, rec],
        hasTrailingAssistantText: false,
      };
    }

    case "tool_end": {
      const id = String(d.id ?? "");
      const startedT = toolStartedAt?.get(id);
      const duration_ms =
        typeof d.duration_ms === "number"
          ? d.duration_ms
          : startedT !== undefined
            ? Math.max(0, nowMs - startedT)
            : null;
      return {
        ...draft,
        toolCalls: draft.toolCalls.map((tc) =>
          tc.id === id
            ? {
                ...tc,
                output: String(d.output ?? ""),
                status: String(d.status ?? "success"),
                duration_ms,
              }
            : tc,
        ),
      };
    }

    default:
      return draft;
  }
}

export function mergeMessagePage(
  current: readonly ChatMessage[],
  olderPage: readonly ChatMessage[],
): ChatMessage[] {
  const existingIds = new Set(current.map((m) => m.id));
  const freshOlder = olderPage.filter((m) => !existingIds.has(m.id));
  return freshOlder.length > 0 ? [...freshOlder, ...current] : [...current];
}

export function mergeFinalSessionMessages(
  current: readonly ChatMessage[],
  sessionId: string,
  detailMessages: readonly ChatMessage[],
): { merged: ChatMessage[]; preservedOlderCount: number } {
  const detailIds = new Set(detailMessages.map((m) => m.id));
  const olderPrefix = current.filter(
    (m) => m.session_id === sessionId && !m.id.startsWith("local-") && !detailIds.has(m.id),
  );
  return {
    merged: [...olderPrefix, ...detailMessages],
    preservedOlderCount: olderPrefix.length,
  };
}

export function makeLocalUserMessage(
  sessionId: string,
  content: string,
  extras?: {
    attachments?: MessageAttachment[];
    mentioned_paths?: string[];
    review_source_session_id?: string | null;
  },
): ChatMessage {
  return {
    id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    session_id: sessionId,
    role: "user",
    content,
    thinking: "",
    tool_calls: [],
    ...(extras?.attachments?.length ? { attachments: extras.attachments } : {}),
    ...(extras?.mentioned_paths?.length ? { mentioned_paths: extras.mentioned_paths } : {}),
    ...(extras?.review_source_session_id
      ? { review_source_session_id: extras.review_source_session_id }
      : {}),
    created_at: new Date().toISOString(),
  };
}

export function makeQueuedPrompt(content: string, pinnedSkills: string[]): QueuedPrompt {
  return {
    id: `queue-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    content,
    pinnedSkills,
    createdAt: new Date().toISOString(),
  };
}

const SKIP_ANSWER = "(skipped — using recommended option)";

export function formatOptimisticQaSummary(
  questions: readonly UserQuestionItem[],
  decision: ResumeDecision,
  answers: readonly QuestionAnswer[],
): string {
  if (decision === "skip" && answers.length === 0) {
    return questions.length === 1
      ? `Q. ${questions[0].question}\nA. ${SKIP_ANSWER}`
      : [
          "Skipped questions (using recommended options)",
          ...questions.map((q, i) => `${i + 1}. ${q.question}`),
        ].join("\n");
  }
  const pairs = questions.map((item, idx) => {
    const ans = answers[idx] ?? answers.find((c) => c.question.trim() === item.question.trim());
    const a =
      !ans || ans.skipped
        ? SKIP_ANSWER
        : ans.custom_text?.trim() || ans.selected_option?.trim() || SKIP_ANSWER;
    return { q: item.question, a };
  });
  return pairs.length === 1
    ? `Q. ${pairs[0].q}\nA. ${pairs[0].a}`
    : pairs.map((p, i) => `${i + 1}. Q. ${p.q}\n   A. ${p.a}`).join("\n");
}

export function parseLeadingSkillMentions(
  input: string,
  installedSkillNames: readonly string[],
): { cleanedContent: string; mentionedSkills: string[] } {
  const known = new Set(installedSkillNames);
  const mentionedSkills: string[] = [];
  let remaining = input.trim();
  while (remaining.startsWith("/")) {
    const m = /^\/([a-z0-9][a-z0-9-]{0,63})(?:\s+([\s\S]*))?$/.exec(remaining);
    if (!m || !known.has(m[1])) break;
    if (!mentionedSkills.includes(m[1])) mentionedSkills.push(m[1]);
    remaining = (m[2] ?? "").trim();
  }
  const fallback =
    mentionedSkills.length > 0
      ? `Follow the instructions in the selected ${mentionedSkills.map((s) => `/${s}`).join(", ")} skill(s) for this workspace and conversation context.`
      : input.trim();
  return { cleanedContent: remaining || fallback, mentionedSkills };
}
