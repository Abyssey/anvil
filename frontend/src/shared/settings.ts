export interface LLMSettings {
  baseUrl: string;
  model: string;
  apiKey: string;
  enableThinking: boolean;
  contextWindow?: number | null;
}

export const SETTINGS_STORAGE_KEY = "llm.settings.v1";

export const DEFAULT_LLM_SETTINGS: LLMSettings = {
  baseUrl: "",
  model: "qwen3.8-flash",
  apiKey: "",
  enableThinking: true,
  contextWindow: null,
};

function sanitizeContextWindow(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 1024 ? Math.floor(raw) : null;
}

export function inferModelContextWindow(model: string): number {
  const low = (model || "").trim().toLowerCase();
  if (low.includes("gemini")) return 1_000_000;
  if (low.includes("claude") || /(gpt-5|o3-|o4-|\bo3\b)/.test(low)) return 200_000;
  return 128_000;
}

export function resolveContextWindow(
  settings: Pick<LLMSettings, "model" | "contextWindow">,
): number {
  return sanitizeContextWindow(settings.contextWindow) ?? inferModelContextWindow(settings.model);
}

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
      contextWindow: sanitizeContextWindow(p.contextWindow),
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
    contextWindow: sanitizeContextWindow(settings.contextWindow),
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
  const cw = sanitizeContextWindow(settings.contextWindow);
  return {
    "X-LLM-Base-Url": normalizeBaseUrl(settings.baseUrl),
    "X-LLM-Model": settings.model.trim(),
    "X-LLM-Api-Key": settings.apiKey.trim(),
    "X-LLM-Enable-Thinking": settings.enableThinking ? "true" : "false",
    ...(cw !== null ? { "X-LLM-Context-Window": String(cw) } : {}),
  };
}
