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
  | { kind: "plan"; prompt: string }
  | { kind: "btw"; question: string }
  | { kind: "fork"; title: string }
  | { kind: "review"; focus: string };

export const DEFAULT_COMPOSER_PLACEHOLDER = "Ask anything, @ to mention, / for commands";
export const PLAN_COMPOSER_PLACEHOLDER = "Describe the task to plan first...";
export const READONLY_REVIEW_PLACEHOLDER = "Ask a question in read-only mode...";

export const COMPOSER_PLACEHOLDER_BY_MODE: Record<RunMode, string> = {
  ask: READONLY_REVIEW_PLACEHOLDER,
  approve: DEFAULT_COMPOSER_PLACEHOLDER,
  plan: PLAN_COMPOSER_PLACEHOLDER,
  auto: DEFAULT_COMPOSER_PLACEHOLDER,
};

const SLASH_TOKEN_RE = /^\/[A-Za-z0-9_-]+$/;
const SLASH_PARTIAL_RE = /^\/[A-Za-z0-9_-]*$/;

const BUILT_IN_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  {
    name: "btw",
    command: "/btw",
    kind: "command",
    argsHint: "<question>",
    description: "Ask a quick side question using current context without adding to history",
  },
  {
    name: "fork",
    command: "/fork",
    kind: "command",
    argsHint: "[title]",
    description: "Branch the current conversation into a new session",
  },
  {
    name: "review",
    command: "/review",
    kind: "command",
    argsHint: "[focus]",
    description: "Review the current git diff in an unbiased read-only session",
  },
  {
    name: "compact",
    command: "/compact",
    kind: "command",
    argsHint: "[focus]",
    description: "Summarize and compact conversation context to free token budget",
  },
  {
    name: "plan",
    command: "/plan",
    kind: "command",
    argsHint: "[task]",
    description: "Run this turn using the step-by-step plan review workflow",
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
  if (cmd === "btw") return { kind: "btw", question: rest };
  if (cmd === "fork") return { kind: "fork", title: rest };
  if (cmd === "review") return { kind: "review", focus: rest };
  return null;
}
