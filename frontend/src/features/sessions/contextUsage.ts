import type {
  ChatMessage,
  CompactionMetadata,
  ModelStepMetric,
  StreamingAssistantDraft,
} from "./types";

const BASE_PROMPT_OVERHEAD_TOKENS = 1_200;

export interface ContextUsageSnapshot {
  usedTokens: number;
  limitTokens: number;
  percent: number;
  source: "exact" | "estimated";
  status: "neutral" | "warning" | "error";
  hasCompactableHistory: boolean;
  lastCompaction: CompactionMetadata | null;
}

function isCjkChar(code: number): boolean {
  return (
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x3130 && code <= 0x318f) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3040 && code <= 0x30ff)
  );
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (isCjkChar(text.charCodeAt(i))) cjk += 1;
  }
  const other = text.length - cjk;
  return Math.max(1, Math.ceil(cjk / 1.5 + other / 4.0));
}

export function formatCompactTokenCount(tokens: number): string {
  const n = Math.max(0, Math.round(tokens));
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1_000)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function findLatestRootStep(steps: readonly ModelStepMetric[] | undefined): ModelStepMetric | null {
  if (!steps) return null;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const s = steps[i];
    if (!s.subagent && s.input_tokens > 0) return s;
  }
  return null;
}

function estimateMessageTokens(msg: ChatMessage): number {
  let total = estimateTextTokens(msg.content) + estimateTextTokens(msg.thinking) + 12;
  for (const tc of msg.tool_calls ?? []) {
    total += estimateTextTokens(tc.name) + estimateTextTokens(tc.output) + 24;
  }
  return total;
}

function estimateDraftTokens(draft: StreamingAssistantDraft | null): number {
  if (!draft) return 0;
  let total = estimateTextTokens(draft.content) + estimateTextTokens(draft.thinking) + 12;
  for (const tc of draft.toolCalls) {
    total += estimateTextTokens(tc.name) + estimateTextTokens(tc.output) + 24;
  }
  return total;
}

export function computeContextUsage(
  messages: readonly ChatMessage[],
  streamingAssistant: StreamingAssistantDraft | null,
  limitTokens: number,
): ContextUsageSnapshot {
  const safeLimit = Math.max(1024, Math.floor(limitTokens));
  let lastCompactionIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].compaction != null) {
      lastCompactionIdx = i;
      break;
    }
  }
  const lastCompaction = lastCompactionIdx >= 0 ? messages[lastCompactionIdx].compaction ?? null : null;
  const activeSlice = lastCompactionIdx >= 0 ? messages.slice(lastCompactionIdx) : messages;
  const postCompactionSlice =
    lastCompactionIdx >= 0 ? messages.slice(lastCompactionIdx + 1) : messages;
  const hasCompactableHistory = activeSlice.some(
    (m) => m.compaction == null && m.content.trim().length > 0,
  );

  if (messages.length === 0 && !streamingAssistant) {
    return {
      usedTokens: 0,
      limitTokens: safeLimit,
      percent: 0,
      source: "estimated",
      status: "neutral",
      hasCompactableHistory: false,
      lastCompaction: null,
    };
  }

  let usedTokens = 0;
  let source: "exact" | "estimated" = "estimated";

  const liveStep = findLatestRootStep(streamingAssistant?.steps);
  if (liveStep) {
    usedTokens = liveStep.input_tokens + liveStep.output_tokens;
    source = "exact";
  } else {
    for (let i = postCompactionSlice.length - 1; i >= 0; i -= 1) {
      const persistedStep = findLatestRootStep(postCompactionSlice[i].trace?.steps);
      if (persistedStep) {
        usedTokens =
          persistedStep.input_tokens +
          persistedStep.output_tokens +
          estimateDraftTokens(streamingAssistant);
        source = streamingAssistant ? "estimated" : "exact";
        break;
      }
    }
  }

  if (usedTokens === 0) {
    if (lastCompaction) {
      usedTokens =
        lastCompaction.after_tokens +
        postCompactionSlice.reduce((acc, m) => acc + estimateMessageTokens(m), 0) +
        estimateDraftTokens(streamingAssistant);
    } else {
      usedTokens =
        BASE_PROMPT_OVERHEAD_TOKENS +
        postCompactionSlice.reduce((acc, m) => acc + estimateMessageTokens(m), 0) +
        estimateDraftTokens(streamingAssistant);
    }
  }

  const rawPct = Math.round((usedTokens / safeLimit) * 100);
  const percent = usedTokens > 0 ? Math.min(100, Math.max(1, rawPct)) : 0;
  const status: "neutral" | "warning" | "error" =
    percent >= 85 ? "error" : percent >= 70 ? "warning" : "neutral";

  return {
    usedTokens,
    limitTokens: safeLimit,
    percent,
    source,
    status,
    hasCompactableHistory,
    lastCompaction,
  };
}
