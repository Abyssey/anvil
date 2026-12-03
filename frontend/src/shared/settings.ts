export interface LLMSettings {
  baseUrl: string;
  model: string;
  apiKey: string;
  enableThinking: boolean;
}

export const SETTINGS_STORAGE_KEY = "llm.settings.v1";

export const DEFAULT_LLM_SETTINGS: LLMSettings = {
  baseUrl: "",
  model: "qwen3.8-flash",
  apiKey: "",
  enableThinking: true,
};

export function loadLLMSettings(): LLMSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LLM_SETTINGS };
    const p = JSON.parse(raw) as Partial<LLMSettings>;
    return {
      baseUrl: typeof p.baseUrl === "string" ? p.baseUrl : DEFAULT_LLM_SETTINGS.baseUrl,
      model: typeof p.model === "string" && p.model.trim() ? p.model : DEFAULT_LLM_SETTINGS.model,
      apiKey: typeof p.apiKey === "string" ? p.apiKey : "",
      enableThinking:
        typeof p.enableThinking === "boolean"
          ? p.enableThinking
          : DEFAULT_LLM_SETTINGS.enableThinking,
    };
  } catch {
    return { ...DEFAULT_LLM_SETTINGS };
  }
}

export function normalizeBaseUrl(raw: string): string {
  const url = raw.trim().replace(/\/+$/, "");
  const match = /\/(chat\/completions|models)$/i.exec(url);
  return match ? url.slice(0, -match[0].length).replace(/\/+$/, "") : url;
}

export function saveLLMSettings(settings: LLMSettings): LLMSettings {
  const normalized: LLMSettings = {
    baseUrl: normalizeBaseUrl(settings.baseUrl),
    model: settings.model.trim() || DEFAULT_LLM_SETTINGS.model,
    apiKey: settings.apiKey.trim(),
    enableThinking: settings.enableThinking,
  };
  window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
}

export function clearLLMSettings(): LLMSettings {
  window.localStorage.removeItem(SETTINGS_STORAGE_KEY);
  return { ...DEFAULT_LLM_SETTINGS };
}

export function isLLMConfigured(settings: LLMSettings): boolean {
  return (
    /^https?:\/\//.test(settings.baseUrl.trim()) &&
    Boolean(settings.model.trim() && settings.apiKey.trim())
  );
}

export function llmHeaders(settings: LLMSettings): Record<string, string> {
  return {
    "X-LLM-Base-Url": normalizeBaseUrl(settings.baseUrl),
    "X-LLM-Model": settings.model.trim(),
    "X-LLM-Api-Key": settings.apiKey.trim(),
    "X-LLM-Enable-Thinking": settings.enableThinking ? "true" : "false",
  };
}
