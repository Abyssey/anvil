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
  | { kind: "grill-me"; prompt: string };

export const GRILL_ME_DEFAULT_PROMPT =
  "현재 작업의 요구사항과 핵심 설계 결정을 `ask_user` 인터뷰로 먼저 명확히 정리해줘.";

export const BUILT_IN_SLASH_COMMANDS: readonly SlashCommandItem[] = [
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
  {
    name: "grill-me",
    command: "/grill-me",
    kind: "command",
    argsHint: "[주제]",
    description: "구현 전 핵심 설계 결정을 ask_user 인터뷰로 정리",
  },
];

export function buildSlashCommandList(
  skills: readonly { name: string; description: string }[],
): SlashCommandItem[] {
  const seen = new Set(BUILT_IN_SLASH_COMMANDS.map((c) => c.name));
  const skillItems: SlashCommandItem[] = [];
  for (const s of skills) {
    if (!s.name || seen.has(s.name)) continue;
    seen.add(s.name);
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
  if (!draft.startsWith("/")) return null;
  if (/\s/.test(draft)) return null;
  return draft.slice(1).toLowerCase();
}

export function filterSlashCommands(
  items: readonly SlashCommandItem[],
  query: string | null,
): SlashCommandItem[] {
  if (query === null) return [];
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter(
    (item) =>
      item.name.toLowerCase().includes(q) || item.description.toLowerCase().includes(q),
  );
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
  if (cmd === "grill-me") return { kind: "grill-me", prompt: rest };
  return null;
}
