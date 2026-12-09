import type { RunMode } from "./types";

export interface SlashCommandItem {
  name: string;
  command: string;
  kind: "command" | "skill";
  description: string;
  argsHint?: string;
}

export type ParsedSlashCommand =
  | { kind: "compact"; focus: string }
  | { kind: "plan"; prompt: string };

export const COMPOSER_PLACEHOLDER_BY_MODE: Record<RunMode, string> = {
  ask: "코드베이스 구조나 동작 원리를 질문하거나 / 명령어를 입력해보세요...",
  plan: "구현 계획을 세우고 승인 후 실행할 작업을 설명해주세요 (/plan, /grill-me)...",
  auto: "탐색부터 수정·검증까지 자율 수행할 작업을 입력해주세요 (/compact, /plan)...",
};

const SLASH_TOKEN_RE = /^\/[A-Za-z0-9_-]+$/;
const SLASH_PARTIAL_RE = /^\/[A-Za-z0-9_-]*$/;

const BUILT_IN_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  {
    name: "compact",
    command: "/compact",
    kind: "command",
    argsHint: "[focus]",
    description: "대화 컨텍스트를 요약·압축하여 토큰 공간 확보",
  },
  {
    name: "plan",
    command: "/plan",
    kind: "command",
    argsHint: "[요청]",
    description: "Plan 모드로 전환 (요청 입력 시 바로 계획 수립)",
  },
];

export function buildSlashCommandList(
  skills: readonly { name: string; description: string }[],
): SlashCommandItem[] {
  const seen = new Set(BUILT_IN_SLASH_COMMANDS.map((c) => c.name.toLowerCase()));
  const skillItems: SlashCommandItem[] = [];
  for (const s of skills) {
    const key = s.name.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    skillItems.push({
      name: s.name,
      command: `/${s.name}`,
      kind: "skill",
      description: s.description || `Run /${s.name} skill`,
    });
  }
  return [...BUILT_IN_SLASH_COMMANDS, ...skillItems];
}

export function getSlashQuery(draft: string): string | null {
  if (!draft.startsWith("/") || /\s$/.test(draft)) return null;
  const tokens = draft.split(/\s+/);
  const preceding = tokens.slice(0, -1);
  const lastToken = tokens[tokens.length - 1] ?? "";
  if (preceding.some((tok) => !SLASH_TOKEN_RE.test(tok))) return null;
  if (!SLASH_PARTIAL_RE.test(lastToken)) return null;
  return lastToken.slice(1).toLowerCase();
}

export function getCompletedLeadingSlashNames(draft: string): Set<string> {
  if (!draft.startsWith("/")) return new Set();
  const tokens = draft.split(/\s+/).filter(Boolean);
  const completedCount = /\s$/.test(draft) ? tokens.length : Math.max(0, tokens.length - 1);
  const names = new Set<string>();
  for (const tok of tokens.slice(0, completedCount)) {
    if (SLASH_TOKEN_RE.test(tok)) {
      names.add(tok.slice(1).toLowerCase());
    }
  }
  return names;
}

export function filterSlashCommands(
  items: readonly SlashCommandItem[],
  query: string | null,
  excludedNames?: ReadonlySet<string>,
): SlashCommandItem[] {
  if (query === null) return [];
  const q = query.trim().toLowerCase();
  const visible = excludedNames?.size
    ? items.filter((item) => !excludedNames.has(item.name.toLowerCase()))
    : items;
  if (!q) return [...visible];
  return visible.filter(
    (item) =>
      item.name.toLowerCase().includes(q) || item.description.toLowerCase().includes(q),
  );
}

export function applySlashCompletion(draft: string, command: string): string {
  const tokens = draft.split(/\s+/);
  const preceding = tokens.slice(0, -1).filter((tok) => SLASH_TOKEN_RE.test(tok));
  return preceding.length > 0 ? `${preceding.join(" ")} ${command} ` : `${command} `;
}

export function toggleSlashTriggerDraft(draft: string, isSlashMenuOpen: boolean): string {
  if (isSlashMenuOpen) {
    const tokens = draft.split(/\s+/);
    const preceding = tokens.slice(0, -1).filter((tok) => SLASH_TOKEN_RE.test(tok));
    return preceding.length > 0 ? `${preceding.join(" ")} ` : "";
  }
  if (!draft) return "/";
  return /\s$/.test(draft) ? `${draft}/` : `${draft} /`;
}

export function parseSlashCommandInvocation(raw: string): ParsedSlashCommand | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return null;
  const match = /^\/([A-Za-z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  const cmd = match[1].toLowerCase();
  const rest = (match[2] ?? "").trim();
  if (cmd === "compact") return { kind: "compact", focus: rest };
  if (cmd === "plan") return { kind: "plan", prompt: rest };
  return null;
}
