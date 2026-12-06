import type { ToolCallRecord } from "@/features/sessions";
import { scrubTraceText } from "./scrub";
import type { GuardrailIntervention, GuardrailKind, TrailKeyValue } from "./types";

export const EXPLORATION_TOOLS = new Set([
  "ls",
  "list_files",
  "glob",
  "find_files",
  "grep",
  "search",
  "search_files",
  "read_file",
  "view_file",
]);
export const MUTATING_TOOLS = new Set(["write_file", "edit_file", "delete"]);
const VERIFY_CMD_RE =
  /\b(pytest|vitest|jest|ruff|eslint|tsc|typecheck|npm\s+test|npm\s+run\s+(?:build|test|typecheck|lint)|astryx\s+doctor|cargo\s+test|go\s+test|unittest|playwright)\b/i;

export const isInFlight = (tc: ToolCallRecord): boolean =>
  tc.status === "running" || tc.status === "pending";

export const isVerifyExec = (tc: ToolCallRecord): boolean =>
  tc.name === "execute" &&
  typeof tc.args?.command === "string" &&
  VERIFY_CMD_RE.test(tc.args.command);

export const formatDurationCompact = (ms: number): string =>
  ms <= 0 ? "0ms" : ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;

export function normalizeWorkspaceRelPath(rawPath: string, workspacePath: string): string {
  let cleaned = rawPath.trim().replace(/\\/g, "/");
  if (!cleaned) return "";
  const normWs = workspacePath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (normWs && cleaned.startsWith(`${normWs}/`)) cleaned = cleaned.slice(normWs.length + 1);
  else if (normWs && cleaned === normWs) return ".";
  return /^\/(artifacts|memories|skills)(\/|$)/.test(cleaned)
    ? cleaned
    : cleaned.replace(/^\/+/, "");
}

export function classifyModulePath(normPath: string): string {
  if (!normPath || normPath === ".") return "(workspace root)";
  for (const v of ["/artifacts", "/memories", "/skills"]) if (normPath.startsWith(v)) return v;
  const segs = normPath.split("/").filter(Boolean);
  if (segs.length <= 1) return "(workspace root)";
  const dirs = segs.slice(0, -1);
  if (dirs[0] === "backend" && dirs[1] === "app" && dirs[2] === "domains") {
    return dirs.slice(0, 4).join("/");
  }
  if (dirs[0] === "frontend" && dirs[1] === "src") return dirs.slice(0, 3).join("/");
  return dirs.slice(0, Math.min(2, dirs.length)).join("/");
}

export function summarizeToolTarget(tc: ToolCallRecord, workspacePath: string): string {
  const a = tc.args ?? {};
  const str = (k: string): string => (typeof a[k] === "string" ? a[k] : "");
  const filePath = str("file_path"),
    dirPath = str("path"),
    pattern = str("pattern");
  if (filePath) return normalizeWorkspaceRelPath(filePath, workspacePath) || filePath;
  if (tc.name === "grep" && pattern) {
    const scope = dirPath
      ? ` (${normalizeWorkspaceRelPath(dirPath, workspacePath) || "/"})`
      : "";
    return scrubTraceText(`"${pattern.slice(0, 48)}"${scope}`);
  }
  if ((tc.name === "ls" || tc.name === "glob") && (pattern || dirPath)) {
    const target = normalizeWorkspaceRelPath(dirPath || "/", workspacePath) || "/";
    return pattern ? `${pattern} (${target})` : target;
  }
  if (tc.name === "execute" && str("command")) {
    return scrubTraceText(str("command").replace(/\s+/g, " ").trim().slice(0, 64));
  }
  if (tc.name === "task") {
    const sub = str("subagent_type") || "subagent";
    return str("description") ? `${sub}: ${scrubTraceText(str("description").slice(0, 56))}` : sub;
  }
  if (tc.name === "write_todos") return `할 일 ${Array.isArray(a.todos) ? a.todos.length : 0}건`;
  if (tc.name === "ask_user") return `질문 ${Array.isArray(a.questions) ? a.questions.length : 1}개`;
  return tc.name;
}

export function buildEditToolDiffPreview(filePath: string, oldStr: string, newStr: string): string {
  const oldLines = oldStr.split("\n");
  const newLines = newStr.split("\n");
  return [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
    ...oldLines.map((l) => `-${scrubTraceText(l)}`),
    ...newLines.map((l) => `+${scrubTraceText(l)}`),
  ].join("\n");
}

export function extractToolInputItems(
  tc: ToolCallRecord,
  workspacePath: string,
): TrailKeyValue[] {
  const a = tc.args ?? {};
  const str = (k: string): string => (typeof a[k] === "string" ? scrubTraceText(a[k]) : "");
  const num = (k: string): number | null => (typeof a[k] === "number" ? a[k] : null);
  const items: TrailKeyValue[] = [];
  const rawFp = str("file_path");
  const normFp = rawFp ? normalizeWorkspaceRelPath(rawFp, workspacePath) || rawFp : "";

  if (tc.name === "read_file" && normFp) {
    items.push({ label: "대상 파일", value: normFp, code: true });
    const off = num("offset"),
      lim = num("limit");
    if (off !== null || lim !== null) {
      items.push({ label: "읽기 범위", value: `offset ${off ?? 0}, limit ${lim ?? 2000}` });
    }
  } else if (tc.name === "edit_file" && normFp) {
    items.push({ label: "수정 파일", value: normFp, code: true });
    if (a.replace_all === true) items.push({ label: "치환 범위", value: "전체 일치 치환 (replace_all)" });
  } else if (tc.name === "write_file" && normFp) {
    items.push({ label: "작성 파일", value: normFp, code: true });
    const c = str("content");
    if (c) {
      items.push({
        label: "작성 분량",
        value: `${c.split("\n").length}줄 (${c.length.toLocaleString()}자)`,
      });
    }
  } else if (tc.name === "delete" && normFp) {
    items.push({ label: "삭제 대상", value: normFp, code: true });
  } else if (tc.name === "grep") {
    if (str("pattern")) items.push({ label: "검색어", value: str("pattern"), code: true });
    const dp = str("path");
    items.push({
      label: "탐색 경로",
      value: dp ? normalizeWorkspaceRelPath(dp, workspacePath) || dp : "/",
      code: true,
    });
    if (str("glob")) items.push({ label: "파일 필터", value: str("glob"), code: true });
  } else if (tc.name === "ls" || tc.name === "glob") {
    if (str("pattern")) items.push({ label: "패턴", value: str("pattern"), code: true });
    const dp = str("path");
    items.push({
      label: "탐색 경로",
      value: dp ? normalizeWorkspaceRelPath(dp, workspacePath) || dp : "/",
      code: true,
    });
  } else if (tc.name === "execute" && str("command")) {
    items.push({ label: "실행 명령어", value: str("command"), code: true });
  } else if (tc.name === "task") {
    if (str("subagent_type")) items.push({ label: "서브에이전트", value: str("subagent_type"), code: true });
    if (str("description")) items.push({ label: "요약", value: str("description") });
  } else if (tc.name === "write_todos" && Array.isArray(a.todos)) {
    items.push({ label: "할 일 항목", value: `${a.todos.length}개 갱신` });
  } else if (tc.name === "ask_user" && Array.isArray(a.questions)) {
    items.push({ label: "질문 목록", value: `${a.questions.length}개 질문` });
  }
  return items;
}

export function classifyGuardrail(tc: ToolCallRecord): GuardrailIntervention | null {
  const output = tc.output || "";
  const args = tc.args ?? {};
  let kind: GuardrailKind | null = null;
  let reason = "";
  if (output.includes("[Verification Three-Strike Rule]")) {
    kind = "ThreeStrike";
    reason = "검증 명령 3회 연속 실패로 자동 재시도 중단";
  } else if (tc.status === "error") {
    const lower = output.toLowerCase();
    if (
      ["unexpected chinese", "cjk han", "fixed-string matching", "blocked unsafe"].some((s) =>
        lower.includes(s),
      )
    ) {
      kind = "LanguageGuard";
    } else if (
      ["command blocked:", "shell command denied", "governance/check file", "governance file"].some(
        (s) => lower.includes(s),
      )
    ) {
      kind = "ShellGuard";
    } else if (lower.includes("plan approval required")) {
      kind = "PlanGate";
    } else if (lower.includes("read-only") || lower.includes("disabled in ask mode")) {
      kind = "ReadOnlyGate";
    } else {
      kind = "ToolError";
    }
    reason = scrubTraceText(output.split("\n")[0].slice(0, 140) || `${tc.name} 호출 오류`);
  }
  return kind
    ? {
        kind,
        toolName: tc.name,
        reason,
        toolCallId: tc.id,
        command: typeof args.command === "string" ? scrubTraceText(args.command) : undefined,
        args,
        fullOutput: scrubTraceText(output || `${tc.name} returned error`),
        durationMs: tc.duration_ms ?? null,
      }
    : null;
}
