const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(Bearer\s+)[A-Za-z0-9._-]{6,}/gi, "$1[REDACTED]"],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]"],
  [/\bAIza[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]"],
  [/\bghp_[A-Za-z0-9]{8,}\b/g, "[REDACTED]"],
];

export const scrubTraceText = (raw: string): string =>
  SECRET_PATTERNS.reduce((out, [pat, rep]) => out.replace(pat, rep), raw);

export function scrubArgsJson(args: Record<string, unknown> | undefined): string {
  try {
    return scrubTraceText(JSON.stringify(args ?? {}, null, 2));
  } catch {
    return "{}";
  }
}
