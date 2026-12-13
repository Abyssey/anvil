import { createParser } from "eventsource-parser";
import { llmHeaders, type LLMSettings } from "@/shared/settings";

export { llmHeaders };
export type { LLMSettings };

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface RawStreamEvent {
  event: string;
  data: Record<string, unknown>;
}

export const enc = encodeURIComponent;
export const JSON_HEADERS = { "Content-Type": "application/json" };

export function buildQuery(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) qs.set(k, String(v));
  }
  const str = qs.toString();
  return str ? `?${str}` : "";
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as {
      error?: { code?: string; message?: string; details?: Record<string, unknown> };
      detail?: string;
    };
    return new ApiError(
      res.status,
      body.error?.code ?? `HTTP_${res.status}`,
      body.error?.message ?? body.detail ?? `Request failed (${res.status})`,
      body.error?.details,
    );
  } catch {
    return new ApiError(res.status, `HTTP_${res.status}`, `Request failed (${res.status})`);
  }
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw await parseErrorResponse(res);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

export const sendJson = <T>(method: string, url: string, body: unknown): Promise<T> =>
  fetchJson(url, { method, headers: JSON_HEADERS, body: JSON.stringify(body) });

export const postJson = <T>(url: string, body: unknown): Promise<T> => sendJson("POST", url, body);

export const postFormData = <T>(
  url: string,
  body: FormData,
  signal?: AbortSignal,
): Promise<T> => fetchJson(url, { method: "POST", body, signal });

export const del = <T = void>(url: string): Promise<T> => fetchJson(url, { method: "DELETE" });

export async function streamSSE(
  url: string,
  body: Record<string, unknown>,
  settings: LLMSettings,
  signal: AbortSignal,
  onEvent: (event: RawStreamEvent) => void,
): Promise<void> {
  const res = await fetch(url, {
    method: "POST",
    headers: { ...JSON_HEADERS, Accept: "text/event-stream", ...llmHeaders(settings) },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw await parseErrorResponse(res);
  if (!res.body) return;

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = createParser({
    onEvent(ev) {
      if (!ev.data) return;
      try {
        const json = JSON.parse(ev.data) as unknown;
        if (json && typeof json === "object" && !Array.isArray(json)) {
          onEvent({ event: ev.event || "message", data: json as Record<string, unknown> });
        }
      } catch {
        // Ignore malformed/truncated SSE JSON frames
      }
    },
  });

  let finished = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        finished = true;
        parser.feed(`${decoder.decode()}\n\n`);
        break;
      }
      parser.feed(decoder.decode(value, { stream: true }));
    }
  } finally {
    if (!finished) {
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
}
