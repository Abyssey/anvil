const PREVIEW_STORAGE_KEY = "workspace.preview.v1";
const MAX_SAVED_PROJECTS = 32;
const MAX_DETECTED_URLS = 8;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);
const BARE_PORT_RE = /^:?(\d{1,5})(\/.*)?$/;
const DETECT_LOCAL_URL_RE = /\bhttp:\/\/(?:localhost|127\.0\.0\.1):(\d{1,5})(?:\/[^\s"'`<>)\]]*)?/gi;

export const DEFAULT_PREVIEW_PRESETS: readonly string[] = [
  "http://localhost:3000/",
  "http://localhost:5173/",
  "http://localhost:8000/",
];

export type PreviewUrlResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly error: string };

export function normalizeLocalPreviewUrl(raw: string): PreviewUrlResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a local URL such as http://localhost:5173." };
  }

  let candidate = trimmed;
  const barePort = BARE_PORT_RE.exec(candidate);
  if (barePort) {
    candidate = `http://localhost:${barePort[1]}${barePort[2] ?? "/"}`;
  } else if (/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?(?:\/|$)/i.test(candidate)) {
    candidate = `http://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      ok: false,
      error: "Invalid URL. Only http://localhost:<port> or http://127.0.0.1:<port> is allowed.",
    };
  }

  if (parsed.protocol !== "http:") {
    return {
      ok: false,
      error: "Only http:// loopback URLs are allowed in Live Preview.",
    };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: "Embedded credentials are not allowed in Live Preview URLs.",
    };
  }
  const host = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) {
    return {
      ok: false,
      error: "Live Preview only allows localhost or 127.0.0.1 URLs.",
    };
  }
  if (!parsed.port) {
    return {
      ok: false,
      error: "Include an explicit port (e.g. http://localhost:5173).",
    };
  }
  const portNum = Number(parsed.port);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return {
      ok: false,
      error: "Port must be between 1 and 65535.",
    };
  }

  return { ok: true, url: parsed.toString() };
}

export function extractLocalPreviewUrls(texts: readonly string[]): string[] {
  const seen = new Set<string>();
  const found: string[] = [];

  for (let i = texts.length - 1; i >= 0; i -= 1) {
    const chunk = texts[i];
    if (!chunk || (!chunk.includes("localhost:") && !chunk.includes("127.0.0.1:"))) {
      continue;
    }
    DETECT_LOCAL_URL_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = DETECT_LOCAL_URL_RE.exec(chunk)) !== null) {
      const cleaned = match[0].replace(/[.,;:!?]+$/, "");
      const norm = normalizeLocalPreviewUrl(cleaned);
      if (norm.ok && !seen.has(norm.url)) {
        seen.add(norm.url);
        found.push(norm.url);
        if (found.length >= MAX_DETECTED_URLS) return found;
      }
    }
  }
  return found;
}

export function formatPreviewChipLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `:${parsed.port}${path}`;
  } catch {
    return url;
  }
}

function readStorageMap(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(PREVIEW_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function loadSavedPreviewUrl(projectKey: string): string | null {
  if (!projectKey) return null;
  const saved = readStorageMap()[projectKey];
  if (!saved) return null;
  const norm = normalizeLocalPreviewUrl(saved);
  return norm.ok ? norm.url : null;
}

export function savePreviewUrl(projectKey: string, url: string): void {
  if (!projectKey) return;
  const norm = normalizeLocalPreviewUrl(url);
  if (!norm.ok) return;
  try {
    const map = readStorageMap();
    delete map[projectKey];
    map[projectKey] = norm.url;
    const keys = Object.keys(map);
    if (keys.length > MAX_SAVED_PROJECTS) {
      for (const stale of keys.slice(0, keys.length - MAX_SAVED_PROJECTS)) {
        delete map[stale];
      }
    }
    window.localStorage.setItem(PREVIEW_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}
