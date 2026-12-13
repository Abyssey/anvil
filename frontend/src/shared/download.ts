import { ApiError } from "./http";

const sanitizeFilename = (raw: string): string => {
  const cleaned = raw.trim().replace(/^["']|["']$/g, "");
  return cleaned.split(/[\\/]/).filter(Boolean).pop() || "";
};

export function extractFilenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const starMatch = /\bfilename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i.exec(header);
  if (starMatch?.[1]) {
    try {
      const decoded = sanitizeFilename(decodeURIComponent(starMatch[1]));
      if (decoded) return decoded;
    } catch {
      /* ignore malformed percent encoding */
    }
  }
  const plainMatch = /\bfilename\s*=\s*("([^"]+)"|[^;]+)/i.exec(header);
  const rawName = plainMatch?.[2] ?? plainMatch?.[1];
  const plain = rawName ? sanitizeFilename(rawName) : "";
  return plain || null;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = sanitizeFilename(filename) || "download";
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => {
      if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
    }, 1000);
  }
}

export function downloadTextFile(
  content: string,
  filename: string,
  mimeType = "text/markdown;charset=utf-8",
): void {
  downloadBlob(new Blob([content], { type: mimeType }), filename);
}

export async function downloadFromUrl(url: string, fallbackFilename: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) {
    let code = "HTTP_ERROR";
    let message = res.statusText || `HTTP ${res.status}`;
    try {
      const parsed = (await res.json()) as { error?: { code?: string; message?: string } };
      if (parsed?.error) {
        code = parsed.error.code ?? code;
        message = parsed.error.message ?? message;
      }
    } catch {
      /* ignore non-JSON error bodies */
    }
    throw new ApiError(res.status, code, message);
  }
  const filename =
    extractFilenameFromDisposition(res.headers.get("Content-Disposition")) || fallbackFilename;
  downloadBlob(await res.blob(), filename);
}
