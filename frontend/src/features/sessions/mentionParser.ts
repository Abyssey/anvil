export interface ActiveMentionSpan {
  query: string;
  start: number;
  end: number;
}

const TRAILING_MENTION_RE = /(?:^|\s)@([^\s@]*)$/;
const TOKEN_EXTRACTION_RE = /(?:^|\s)@([A-Za-z0-9._/\-\uAC00-\uD7A3]+)(?=$|\s|[.,:;!?)}\]])/g;

export function getActiveMention(draft: string): ActiveMentionSpan | null {
  if (!draft) return null;
  const match = TRAILING_MENTION_RE.exec(draft);
  if (!match) return null;
  const query = match[1] ?? "";
  const atOffset = match[0].startsWith("@") ? 0 : 1;
  const start = match.index + atOffset;
  return { query, start, end: draft.length };
}

export function applyMentionCompletion(draft: string, relPath: string): string {
  const active = getActiveMention(draft);
  const clean = relPath.trim().replace(/^\/+/, "");
  if (!active) {
    if (!draft) return `@${clean} `;
    return /\s$/.test(draft) ? `${draft}@${clean} ` : `${draft} @${clean} `;
  }
  const before = draft.slice(0, active.start);
  return `${before}@${clean} `;
}

export function toggleMentionTriggerDraft(draft: string, isMentionOpen: boolean): string {
  if (isMentionOpen) {
    const active = getActiveMention(draft);
    if (!active) return draft;
    return draft.slice(0, active.start);
  }
  if (!draft) return "@";
  return /\s$/.test(draft) ? `${draft}@` : `${draft} @`;
}

export function extractMentionedPaths(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of text.matchAll(TOKEN_EXTRACTION_RE)) {
    const raw = (m[1] ?? "").trim().replace(/^\/+|\/+$/g, "");
    if (!raw || raw.includes("..") || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}
