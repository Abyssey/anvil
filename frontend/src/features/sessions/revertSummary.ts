import type { ChatMessage } from "./types";

const isSynthesizedQa = (c: string) =>
  c.startsWith("Q. ") || c.startsWith("1. Q. ") || c.startsWith("Skipped questions") || c.startsWith("\uC9C8\uBB38 \uAC74\uB108\uB700");

export function summarizeRevertImpact(messages: readonly ChatMessage[], targetId: string | null) {
  const targetIdx = targetId ? messages.findIndex((m) => m.id === targetId) : -1;
  if (targetIdx < 0) return { affectedFiles: [] as string[], laterTurnCount: 0 };
  let start = targetIdx;
  if (messages[start].role === "assistant") {
    while (start > 0) {
      const prev = messages[start - 1];
      start -= 1;
      if (prev.role === "assistant" || (isSynthesizedQa(prev.content) && start >= 1)) continue;
      break;
    }
  }
  const affectedFiles = [...new Set(messages.slice(start).flatMap((m) => m.changed_files ?? []))];
  const laterTurnCount = messages.slice(targetIdx + 1).filter((m) => m.role === "assistant").length;
  return { affectedFiles, laterTurnCount };
}

export function formatRevertDescription(files: string[], laterTurns: number): string {
  const later =
    laterTurns > 0 ? ` and ${laterTurns} later ${laterTurns === 1 ? "turn" : "turns"}` : "";
  const tail = `removes this turn${later} from the session, and places your prompt back in the composer.`;
  if (files.length === 0) {
    return `Removes this turn${later} from the session and places your prompt back in the composer.`;
  }
  const more = files.length > 3 ? ` (+${files.length - 3} more)` : "";
  return `Restores ${files.length} workspace ${files.length === 1 ? "file" : "files"} (${files.slice(0, 3).join(", ")}${more}) to before this turn, ${tail}`;
}
