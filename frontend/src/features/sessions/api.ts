import {
  buildQuery,
  del,
  enc,
  fetchJson,
  JSON_HEADERS,
  llmHeaders,
  postFormData,
  postJson,
  sendJson,
  streamSSE,
  type LLMSettings,
} from "@/shared/http";
import type {
  CompactSessionResponse,
  ForkSessionResponse,
  MessageAttachment,
  MessagePageResponse,
  QuestionAnswer,
  ResumeDecision,
  RevertSessionResponse,
  ReviewSessionResponse,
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
    mode: RunMode = "approve",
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
    body: {
      content: string;
      mode: RunMode;
      pinned_skills: string[];
      attachment_ids?: string[];
      mentioned_paths?: string[];
      review_source_session_id?: string | null;
    },
    settings: LLMSettings,
    signal: AbortSignal,
    onEvent: (event: StreamEvent) => void,
  ): Promise<void> =>
    streamSSE(`/api/sessions/${enc(sessionId)}/messages/stream`, body, settings, signal, onEvent),
  uploadAttachment: (
    sessionId: string,
    file: File,
    signal?: AbortSignal,
  ): Promise<MessageAttachment> => {
    const form = new FormData();
    form.append("file", file);
    return postFormData(`/api/sessions/${enc(sessionId)}/attachments`, form, signal);
  },
  streamBtw: (
    sessionId: string,
    body: { question: string; mentioned_paths?: string[] },
    settings: LLMSettings,
    signal: AbortSignal,
    onEvent: (event: StreamEvent) => void,
  ): Promise<void> =>
    streamSSE(`/api/sessions/${enc(sessionId)}/btw/stream`, body, settings, signal, onEvent),
  forkSession: (
    sessionId: string,
    body?: { up_to_message_id?: string; title?: string },
  ): Promise<ForkSessionResponse> =>
    postJson(`/api/sessions/${enc(sessionId)}/fork`, body ?? {}),
  createReviewSession: (
    sessionId: string,
    focus?: string,
  ): Promise<ReviewSessionResponse> =>
    postJson(`/api/sessions/${enc(sessionId)}/review`, focus ? { focus } : {}),
  streamResume: (
    sessionId: string,
    body: { decision: ResumeDecision; feedback: string | null; answers?: QuestionAnswer[] },
    settings: LLMSettings,
    signal: AbortSignal,
    onEvent: (event: StreamEvent) => void,
  ): Promise<void> =>
    streamSSE(`/api/sessions/${enc(sessionId)}/resume`, body, settings, signal, onEvent),
};
