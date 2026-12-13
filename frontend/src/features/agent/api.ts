import { buildQuery, fetchJson, llmHeaders, type LLMSettings } from "@/shared/http";
import type { LlmPingResult, PromptPreviewResponse } from "./types";

export const agentApi = {
  pingLLM: (settings: LLMSettings): Promise<LlmPingResult> =>
    fetchJson("/api/agent/llm-ping", { method: "POST", headers: llmHeaders(settings) }),

  getPromptPreview: (
    path: string,
    mode: string,
    signal?: AbortSignal,
  ): Promise<PromptPreviewResponse> =>
    fetchJson(`/api/agent/prompt-preview${buildQuery({ path, mode })}`, { signal }),
};
