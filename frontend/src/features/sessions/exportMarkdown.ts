import { downloadTextFile } from "@/shared/download";
import type { ChatMessage, Session } from "./types";

function slugifyTitle(title: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[^a-z0-9\uAC00-\uD7A3]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "session";
}

function summarizeArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args);
  if (entries.length === 0) return "";
  for (const key of ["file_path", "path", "command", "pattern", "query", "url"]) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim().slice(0, 80);
    }
  }
  const first = entries[0];
  return `${first[0]}=${String(first[1] ?? "").slice(0, 60)}`;
}

export function formatSessionMarkdown(
  session: Session,
  messages: readonly ChatMessage[],
): string {
  const lines: string[] = [
    `# ${session.title || "Session Transcript"}`,
    "",
    `- **Session ID**: \`${session.id}\``,
    `- **Workspace**: \`${session.workspace_path}\``,
    `- **Mode**: \`${session.mode}\``,
  ];
  if (session.workspace_kind === "worktree" && session.worktree_branch) {
    lines.push(`- **Worktree Branch**: \`${session.worktree_branch}\``);
  }
  lines.push(`- **Exported**: ${new Date().toISOString()}`, "", "---", "");

  for (const msg of messages) {
    const heading = msg.role === "user" ? "## User" : "## Assistant";
    lines.push(heading, "");
    if (msg.thinking?.trim()) {
      lines.push(
        "<details>",
        "<summary>Reasoning</summary>",
        "",
        msg.thinking.trim(),
        "",
        "</details>",
        "",
      );
    }
    if (msg.tool_calls.length > 0) {
      lines.push("### Tool Calls", "");
      for (const tc of msg.tool_calls) {
        const target = summarizeArgs(tc.args);
        const dur = typeof tc.duration_ms === "number" ? ` (${tc.duration_ms}ms)` : "";
        lines.push(
          `- \`${tc.name}\`${target ? ` — \`${target.replace(/`/g, "'")}\`` : ""} [${tc.status}]${dur}`,
        );
      }
      lines.push("");
    }
    if (msg.content.trim()) {
      lines.push(msg.content.trim(), "");
    }
    if (msg.changed_files && msg.changed_files.length > 0) {
      lines.push(`> Changed files: ${msg.changed_files.map((f) => `\`${f}\``).join(", ")}`, "");
    }
    lines.push("---", "");
  }

  return `${lines.join("\n").trim()}\n`;
}

export function exportSessionAsMarkdown(
  session: Session,
  messages: readonly ChatMessage[],
): string {
  const markdown = formatSessionMarkdown(session, messages);
  const filename = `${slugifyTitle(session.title)}-${session.id.slice(0, 8)}.md`;
  downloadTextFile(markdown, filename, "text/markdown;charset=utf-8");
  return filename;
}
