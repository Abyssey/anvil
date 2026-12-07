import {
  buildQuery,
  del,
  enc,
  fetchJson,
  JSON_HEADERS,
  llmHeaders,
  postJson,
  sendJson,
  streamSSE,
  type LLMSettings,
} from "@/shared/http";
import type {
  CompactSessionResponse,
  MessagePageResponse,
  QuestionAnswer,
  ResumeDecision,
  RevertSessionResponse,
  RunMode,
  Session,
  SessionDetail,
  SteerSessionResponse,
  StreamEvent,
  WorktreeDeleteChoice,
  WorktreeMergePreview,
  WorktreeMergeResponse,
  WorktreeMergeStrategy,
} from "./types";

export const sessionsApi = {
  listSessions: (): Promise<Session[]> => fetchJson("/api/sessions"),
  createSession: (
    workspacePath?: string,
    mode: RunMode = "ask",
    projectId?: string,
  ): Promise<Session> =>
    postJson("/api/sessions", {
      project_id: projectId ?? null,
      workspace_path: workspacePath ?? null,
      mode,
    }),
  getSession: (sessionId: string, limit = 20): Promise<SessionDetail> =>
    fetchJson(`/api/sessions/${enc(sessionId)}${buildQuery({ limit })}`),
  listMessagesPage: (
    sessionId: string,
    beforeId?: string,
    limit = 20,
  ): Promise<MessagePageResponse> =>
    fetchJson(
      `/api/sessions/${enc(sessionId)}/messages${buildQuery({ limit, before_id: beforeId || undefined })}`,
    ),
  updateSession: (
    sessionId: string,
    patch: { title?: string; workspace_path?: string; mode?: RunMode; is_pinned?: boolean },
  ): Promise<Session> => sendJson("PATCH", `/api/sessions/${enc(sessionId)}`, patch),
  deleteSession: (sessionId: string, worktree?: WorktreeDeleteChoice): Promise<void> =>
    del(`/api/sessions/${enc(sessionId)}${buildQuery({ worktree })}`),
  enableWorktree: (sessionId: string): Promise<Session> =>
    postJson(`/api/sessions/${enc(sessionId)}/worktree`, {}),
  disableWorktree: (sessionId: string): Promise<Session> =>
    del(`/api/sessions/${enc(sessionId)}/worktree`),
  previewWorktreeMerge: (sessionId: string): Promise<WorktreeMergePreview> =>
    fetchJson(`/api/sessions/${enc(sessionId)}/worktree/merge-preview`),
  mergeWorktree: (
    sessionId: string,
    body: { strategy: WorktreeMergeStrategy; commit_message: string; cleanup: boolean },
  ): Promise<WorktreeMergeResponse> =>
    postJson(`/api/sessions/${enc(sessionId)}/worktree/merge`, body),
  revertSessionTurn: (sessionId: string, messageId: string): Promise<RevertSessionResponse> =>
    postJson(`/api/sessions/${enc(sessionId)}/revert`, { message_id: messageId }),
  compactSession: (
    sessionId: string,
    focus: string | undefined,
    settings: LLMSettings,
  ): Promise<CompactSessionResponse> =>
    fetchJson(`/api/sessions/${enc(sessionId)}/compact`, {
      method: "POST",
      headers: { ...JSON_HEADERS, ...llmHeaders(settings) },
      body: JSON.stringify({ focus: focus?.trim() || null }),
    }),
  steerSession: (
    sessionId: string,
    body: { content: string; pinned_skills?: string[] },
  ): Promise<SteerSessionResponse> =>
    postJson(`/api/sessions/${enc(sessionId)}/steer`, {
      content: body.content,
      pinned_skills: body.pinned_skills ?? [],
    }),
  streamMessage: (
    sessionId: string,
    body: { content: string; mode: RunMode; pinned_skills: string[] },
    settings: LLMSettings,
    signal: AbortSignal,
    onEvent: (event: StreamEvent) => void,
  ): Promise<void> =>
    streamSSE(`/api/sessions/${enc(sessionId)}/messages/stream`, body, settings, signal, onEvent),
  streamResume: (
    sessionId: string,
    body: { decision: ResumeDecision; feedback: string | null; answers?: QuestionAnswer[] },
    settings: LLMSettings,
    signal: AbortSignal,
    onEvent: (event: StreamEvent) => void,
  ): Promise<void> =>
    streamSSE(`/api/sessions/${enc(sessionId)}/resume`, body, settings, signal, onEvent),
};
