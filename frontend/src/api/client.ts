import { createParser } from "eventsource-parser";
import type {
  ArtifactBundle, ArtifactKind, CatalogTab, DirectoryBrowseResponse, FilePreview,
  InstalledSkill, InstalledSkillDetail, MessagePageResponse, Project, ProjectMemory,
  PromptPreviewResponse, RemoteSkillSummary, RevertSessionResponse, RunMode, Session,
  SessionDetail, SkillCatalogPage, SkillInstallRequest, SkillPreview, SkillScope,
  SteerSessionResponse, StreamEvent, TreeNode, WorkspaceDiff, WorkspaceInfo,
} from "./types";
import { normalizeBaseUrl, type LLMSettings } from "../state/settings";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function llmHeaders(settings: LLMSettings): Record<string, string> {
  return {
    "X-LLM-Base-Url": normalizeBaseUrl(settings.baseUrl),
    "X-LLM-Model": settings.model.trim(),
    "X-LLM-Api-Key": settings.apiKey.trim(),
    "X-LLM-Enable-Thinking": settings.enableThinking ? "true" : "false",
  };
}

const enc = encodeURIComponent;
const JSON_HEADERS = { "Content-Type": "application/json" };

function buildQuery(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) qs.set(k, String(v));
  }
  const str = qs.toString();
  return str ? `?${str}` : "";
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string }; detail?: string };
    return new ApiError(
      res.status,
      body.error?.code ?? `HTTP_${res.status}`,
      body.error?.message ?? body.detail ?? `Request failed (${res.status})`,
    );
  } catch {
    return new ApiError(res.status, `HTTP_${res.status}`, `Request failed (${res.status})`);
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw await parseErrorResponse(res);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

const sendJson = <T>(method: string, url: string, body: unknown): Promise<T> =>
  fetchJson(url, { method, headers: JSON_HEADERS, body: JSON.stringify(body) });
const postJson = <T>(url: string, body: unknown): Promise<T> => sendJson("POST", url, body);
const del = <T = void>(url: string): Promise<T> => fetchJson(url, { method: "DELETE" });

export const apiClient = {
  getDefaultWorkspace: (): Promise<WorkspaceInfo> => fetchJson("/api/workspace/default"),
  validateWorkspace: (path: string): Promise<WorkspaceInfo> => fetchJson(`/api/workspace/validate?path=${enc(path)}`),
  browseDirectories: (path?: string): Promise<DirectoryBrowseResponse> =>
    fetchJson(`/api/workspace/browse${path ? `?path=${enc(path)}` : ""}`),
  createDirectory: (parentPath: string, name: string): Promise<WorkspaceInfo> =>
    postJson("/api/workspace/mkdir", { parent_path: parentPath, name }),
  saveTraceReport: (workspacePath: string, relPath: string, content: string): Promise<{ saved_path: string }> =>
    postJson("/api/workspace/trace-report", { workspace_path: workspacePath, rel_path: relPath, content }),
  getPromptPreview: (path: string, mode: RunMode): Promise<PromptPreviewResponse> =>
    fetchJson(`/api/workspace/prompt-preview?path=${enc(path)}&mode=${enc(mode)}`),

  listProjects: (): Promise<Project[]> => fetchJson("/api/projects"),
  createProject: (path: string): Promise<Project> => postJson("/api/projects", { path }),
  deleteProject: (projectId: string): Promise<void> => del(`/api/projects/${enc(projectId)}`),
  getProjectMemory: (projectId: string): Promise<ProjectMemory> => fetchJson(`/api/projects/${enc(projectId)}/memory`),
  updateProjectMemory: (projectId: string, content: string): Promise<ProjectMemory> =>
    sendJson("PUT", `/api/projects/${enc(projectId)}/memory`, { content }),
  clearProjectMemory: (projectId: string): Promise<void> => del(`/api/projects/${enc(projectId)}/memory`),

  listInstalledSkills: (workspacePath?: string): Promise<InstalledSkill[]> =>
    fetchJson(`/api/skills/installed${workspacePath ? `?workspace_path=${enc(workspacePath)}` : ""}`),
  getInstalledSkillDetail: (scope: SkillScope, name: string, workspacePath?: string): Promise<InstalledSkillDetail> =>
    fetchJson(`/api/skills/installed/${enc(scope)}/${enc(name)}${workspacePath ? `?workspace_path=${enc(workspacePath)}` : ""}`),
  browseSkillsCatalog: (tab: CatalogTab = "all-time", page = 0, workspacePath?: string): Promise<SkillCatalogPage> =>
    fetchJson(`/api/skills/catalog${buildQuery({ tab, page, workspace_path: workspacePath || undefined })}`),
  searchSkillsCatalog: (q: string, limit = 20, workspacePath?: string): Promise<RemoteSkillSummary[]> =>
    fetchJson(`/api/skills/search${buildQuery({ q, limit, workspace_path: workspacePath || undefined })}`),
  previewRemoteSkill: (source: string, skillId?: string): Promise<SkillPreview> =>
    fetchJson(`/api/skills/preview${buildQuery({ source, skill_id: skillId || undefined })}`),
  installSkill: (req: SkillInstallRequest): Promise<InstalledSkill> => postJson("/api/skills/install", req),
  deleteSkill: (scope: SkillScope, name: string, workspacePath?: string): Promise<void> =>
    del(`/api/skills/${enc(scope)}/${enc(name)}${workspacePath ? `?workspace_path=${enc(workspacePath)}` : ""}`),

  getWorkspaceTree: (path: string, relPath = "", maxDepth = 3): Promise<TreeNode[]> =>
    fetchJson(`/api/workspace/tree${buildQuery({ path, rel_path: relPath, max_depth: maxDepth })}`),
  getWorkspaceFile: (path: string, relPath: string): Promise<FilePreview> =>
    fetchJson(`/api/workspace/file${buildQuery({ path, rel_path: relPath })}`),
  getWorkspaceDiff: (path: string): Promise<WorkspaceDiff> => fetchJson(`/api/workspace/diff?path=${enc(path)}`),
  revertWorkspaceDiff: (path: string, files?: string[]): Promise<WorkspaceDiff> =>
    postJson("/api/workspace/diff/revert", { path, files: files ?? null }),
  pingLLM: (settings: LLMSettings): Promise<{ ok: boolean; base_url: string; model: string }> =>
    fetchJson("/api/workspace/llm-ping", { method: "POST", headers: llmHeaders(settings) }),

  listSessions: (): Promise<Session[]> => fetchJson("/api/sessions"),
  createSession: (workspacePath?: string, mode: RunMode = "ask", projectId?: string): Promise<Session> =>
    postJson("/api/sessions", { project_id: projectId ?? null, workspace_path: workspacePath ?? null, mode }),
  getSession: (sessionId: string, limit = 20): Promise<SessionDetail> =>
    fetchJson(`/api/sessions/${enc(sessionId)}${buildQuery({ limit })}`),
  listMessagesPage: (sessionId: string, beforeId?: string, limit = 20): Promise<MessagePageResponse> =>
    fetchJson(`/api/sessions/${enc(sessionId)}/messages${buildQuery({ limit, before_id: beforeId || undefined })}`),
  updateSession: (sessionId: string, patch: { title?: string; workspace_path?: string; mode?: RunMode }): Promise<Session> =>
    sendJson("PATCH", `/api/sessions/${enc(sessionId)}`, patch),
  deleteSession: (sessionId: string): Promise<void> => del(`/api/sessions/${enc(sessionId)}`),
  revertSessionTurn: (sessionId: string, messageId: string): Promise<RevertSessionResponse> =>
    postJson(`/api/sessions/${enc(sessionId)}/revert`, { message_id: messageId }),
  steerSession: (sessionId: string, body: { content: string; pinned_skills?: string[] }): Promise<SteerSessionResponse> =>
    postJson(`/api/sessions/${enc(sessionId)}/steer`, { content: body.content, pinned_skills: body.pinned_skills ?? [] }),
  listArtifacts: (sessionId: string): Promise<ArtifactBundle> => fetchJson(`/api/sessions/${enc(sessionId)}/artifacts`),
  saveArtifactToWorkspace: (
    sessionId: string, kind: ArtifactKind, workspacePath: string, relativePath: string,
  ): Promise<{ saved_path: string }> =>
    postJson(`/api/sessions/${enc(sessionId)}/artifacts/${enc(kind)}/save`, {
      workspace_path: workspacePath,
      relative_path: relativePath,
    }),

  async streamSSE(
    url: string,
    body: Record<string, unknown>,
    settings: LLMSettings,
    signal: AbortSignal,
    onEvent: (event: StreamEvent) => void,
  ): Promise<void> {
    const res = await fetch(url, {
      method: "POST",
      headers: { ...JSON_HEADERS, Accept: "text/event-stream", ...llmHeaders(settings) },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) throw await parseErrorResponse(res);
    if (!res.body) return;

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const parser = createParser({
      onEvent(ev) {
        if (!ev.data) return;
        try {
          const json = JSON.parse(ev.data) as unknown;
          if (json && typeof json === "object" && !Array.isArray(json)) {
            onEvent({ event: ev.event || "message", data: json as Record<string, unknown> });
          }
        } catch {
          // Ignore malformed/truncated SSE JSON frames
        }
      },
    });

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          parser.feed(`${decoder.decode()}\n\n`);
          break;
        }
        parser.feed(decoder.decode(value, { stream: true }));
      }
    } finally {
      reader.releaseLock();
    }
  },
};
