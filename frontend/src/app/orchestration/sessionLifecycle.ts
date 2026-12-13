import { ApiError } from "@/shared/http";
import { isLLMConfigured } from "@/shared/settings";
import { formatErrorMessage } from "@/shared/errors";
import { useAgentStore } from "@/features/agent";
import { artifactsApi, useArtifactsStore } from "@/features/agent";
import { type Project, projectsApi, useProjectsStore } from "@/features/workspace";
import {
  mergeMessagePage,
  resolveSessionRunMode,
  type RunMode,
  type Session,
  sessionsApi,
  useSessionsStore,
  type WorkspaceKind,
  type WorktreeDeleteChoice,
  type WorktreeMergeResponse,
  type WorktreeMergeStrategy,
} from "@/features/sessions";
import { useSkillsStore } from "@/features/skills";
import { useTrailStore } from "@/features/trail";
import { useWorkspaceStore, workspaceApi } from "@/features/workspace";
import { useWorkbenchUiStore } from "@/app/workbenchUiStore";
import { dismissBtwQuestion } from "./btwCoordinator";
import { abortSessionStream, flushSessionDeltas } from "./streamCoordinator";

let loadSeq = 0;
let loadingOlder = false;

export const sessionMatchesProject = (s: Session, p: Pick<Project, "id" | "path">): boolean =>
  s.project_id === p.id || (!s.project_id && s.workspace_path === p.path);

const sessionsMatchingProject = (list: Session[], p: Pick<Project, "id" | "path">): Session[] =>
  list.filter((s) => sessionMatchesProject(s, p));

export const projectForSession = (projects: Project[], s: Session): Project | undefined =>
  projects.find((p) => (s.project_id ? p.id === s.project_id : p.path === s.workspace_path));

export function resetActiveSessionView(): void {
  loadSeq += 1;
  loadingOlder = false;
  useSessionsStore.getState().resetActiveView();
  useArtifactsStore.getState().reset();
  useWorkspaceStore.getState().setDiff(null);
  useWorkspaceStore.getState().setDiffFocus(null);
}

export function resetLifecycleCounters(): void {
  loadSeq += 1;
  loadingOlder = false;
}

export async function loadSessionDetail(sessionId: string, knownProjects?: Project[]): Promise<void> {
  const seq = ++loadSeq;
  loadingOlder = false;
  useSessionsStore.getState().setIsLoadingOlderMessages(false);

  const [detail, artBundle] = await Promise.all([
    sessionsApi.getSession(sessionId, 20),
    artifactsApi.listArtifacts(sessionId),
  ]);
  if (seq !== loadSeq) return;
  flushSessionDeltas(sessionId);

  const sess = useSessionsStore.getState();
  const activeRun = sess.streamingBySession[sessionId];
  const effectiveSession =
    activeRun && detail.session.status !== "running"
      ? { ...detail.session, status: "running" as const }
      : detail.session;
  sess.setActiveSession(effectiveSession);
  const tailSlice = detail.messages.slice(-Math.max(1, activeRun?.localMessages.length ?? 0));
  const pendingLocals = (activeRun?.localMessages ?? []).filter(
    (lm) => !tailSlice.some((m) => m.role === lm.role && m.content === lm.content),
  );
  sess.setMessages([...detail.messages, ...pendingLocals]);
  sess.setHasMoreMessages(Boolean(detail.has_more_messages));
  sess.setMode(resolveSessionRunMode(effectiveSession.mode, "approve"));

  useWorkspaceStore.getState().setWorkspace(detail.session.workspace_path, useWorkspaceStore.getState().workspaceInfo);
  useWorkspaceStore.getState().setWorkspaceError(null);
  useArtifactsStore.getState().setArtifacts(artBundle);

  const projs = knownProjects ?? useProjectsStore.getState().projects;
  const matched = projectForSession(projs, detail.session);
  if (matched) useProjectsStore.getState().setActiveProjectId(matched.id);

  const effectivePid = matched?.id ?? detail.session.project_id ?? undefined;
  void useSkillsStore
    .getState()
    .refreshInstalledSkills(detail.session.workspace_path || undefined, effectivePid);

  try {
    const [info, diffData] = await Promise.all([
      workspaceApi.validateWorkspace(detail.session.workspace_path),
      workspaceApi.getWorkspaceDiff(detail.session.workspace_path),
    ]);
    if (seq !== loadSeq) return;
    useWorkspaceStore.getState().setWorkspace(detail.session.workspace_path, info);
    useWorkspaceStore.getState().setDiff(diffData);
  } catch (err) {
    if (seq !== loadSeq) return;
    useWorkspaceStore.getState().setWorkspace(detail.session.workspace_path, null);
    useWorkspaceStore.getState().setWorkspaceError(formatErrorMessage(err, "Invalid workspace"));
  }
}

export async function ensureProjectSession(proj: Project, sessionPool: Session[], knownProjects?: Project[]): Promise<void> {
  useProjectsStore.getState().setActiveProjectId(proj.id);
  useWorkspaceStore.getState().setWorkspace(proj.path, useWorkspaceStore.getState().workspaceInfo);
  const existing = sessionsMatchingProject(sessionPool, proj);
  if (existing.length > 0) { await loadSessionDetail(existing[0].id, knownProjects); return; }
  const created = await sessionsApi.createSession(proj.path, useSessionsStore.getState().mode, proj.id);
  useSessionsStore.getState().upsertSession(created);
  await loadSessionDetail(created.id, knownProjects);
}

export async function createNewSession(projectId?: string): Promise<void> {
  resetActiveSessionView();
  const projs = useProjectsStore.getState().projects;
  const activePid = useProjectsStore.getState().activeProjectId;
  const targetProj = (projectId ? projs.find((p) => p.id === projectId) : undefined) ?? projs.find((p) => p.id === activePid) ?? projs[0];
  const created = await sessionsApi.createSession(
    targetProj?.path ?? (useWorkspaceStore.getState().workspacePath || undefined),
    useSessionsStore.getState().mode,
    targetProj?.id,
  );
  if (targetProj) {
    useProjectsStore.getState().setActiveProjectId(targetProj.id);
    useWorkspaceStore.getState().setWorkspace(targetProj.path, null);
  }
  useSessionsStore.getState().upsertSession(created);
  await loadSessionDetail(created.id);
}

export async function selectSession(sessionId: string): Promise<void> {
  if (useSessionsStore.getState().activeSession?.id === sessionId) {
    useSessionsStore.getState().setStreamError(null);
    return;
  }
  resetActiveSessionView();
  await loadSessionDetail(sessionId);
}

export async function setSessionWorkspaceMode(sessionId: string, kind: WorkspaceKind): Promise<void> {
  const sess = useSessionsStore.getState();
  const cur = sess.activeSession;
  if (!cur || cur.id !== sessionId || sess.isStreaming || sess.streamingBySession[sessionId]) return;
  if (sess.messages.length > 0 || cur.pending_interrupt) return;
  if ((cur.workspace_kind ?? "local") === kind) return;
  sess.setStreamError(null);
  try {
    const updated =
      kind === "worktree"
        ? await sessionsApi.enableWorktree(sessionId)
        : await sessionsApi.disableWorktree(sessionId);
    const latest = useSessionsStore.getState();
    if (latest.activeSession?.id === updated.id) latest.applyActiveSession(updated);
    else latest.upsertSession(updated);
    useWorkspaceStore.getState().bumpTreeRevision();
    const [info, diffData] = await Promise.all([
      workspaceApi.validateWorkspace(updated.workspace_path),
      workspaceApi.getWorkspaceDiff(updated.workspace_path),
    ]);
    if (useSessionsStore.getState().activeSession?.id === updated.id) {
      useWorkspaceStore.getState().setWorkspace(updated.workspace_path, info);
      useWorkspaceStore.getState().setDiff(diffData);
    }
  } catch (err) {
    useSessionsStore.getState().setStreamError(formatErrorMessage(err, "Failed to change workspace mode"));
  }
}

export async function mergeSessionWorktree(
  sessionId: string,
  params: { strategy: WorktreeMergeStrategy; commit_message: string; cleanup: boolean },
): Promise<WorktreeMergeResponse> {
  const sess = useSessionsStore.getState();
  sess.setStreamError(null);
  const res = await sessionsApi.mergeWorktree(sessionId, params);
  const latest = useSessionsStore.getState();
  if (latest.activeSession?.id === res.session.id) latest.applyActiveSession(res.session);
  else latest.upsertSession(res.session);
  useWorkspaceStore.getState().bumpTreeRevision();
  const [info, diffData, artBundle] = await Promise.all([
    workspaceApi.validateWorkspace(res.session.workspace_path).catch(() => null),
    workspaceApi.getWorkspaceDiff(res.session.workspace_path).catch(() => null),
    artifactsApi.listArtifacts(res.session.id).catch(() => null),
  ]);
  if (useSessionsStore.getState().activeSession?.id === res.session.id) {
    useWorkspaceStore.getState().setWorkspace(res.session.workspace_path, info);
    if (diffData) useWorkspaceStore.getState().setDiff(diffData);
    if (artBundle) useArtifactsStore.getState().setArtifacts(artBundle);
  }
  return res;
}

export async function removeSession(
  sessionId: string,
  worktreeChoice?: WorktreeDeleteChoice,
): Promise<void> {
  const isRemovingActive = useSessionsStore.getState().activeSession?.id === sessionId;
  await abortSessionStream(sessionId, { forDelete: true });
  try {
    await sessionsApi.deleteSession(sessionId, worktreeChoice);
  } catch (err) {
    if (err instanceof ApiError && err.code === "WORKTREE_HAS_CHANGES" && !worktreeChoice) {
      const target = useSessionsStore.getState().sessions.find((s) => s.id === sessionId);
      const det = err.details ?? {};
      useWorkbenchUiStore.getState().setPendingWorktreeDelete({
        sessionId,
        sessionTitle: target?.title ?? sessionId,
        branch: typeof det.branch === "string" ? det.branch : (target?.worktree_branch ?? ""),
        worktreePath:
          typeof det.worktree_path === "string"
            ? det.worktree_path
            : (target?.workspace_path ?? ""),
        changedFiles: typeof det.changed_files === "number" ? det.changed_files : 0,
        ahead: typeof det.ahead === "number" ? det.ahead : 0,
      });
      return;
    }
    useSessionsStore.getState().setStreamError(formatErrorMessage(err, "Failed to delete session"));
    throw err;
  }
  useWorkbenchUiStore.getState().setPendingWorktreeDelete(null);
  if (isRemovingActive) resetActiveSessionView();
  useSessionsStore.getState().evictSession(sessionId);
  dismissBtwQuestion(sessionId);
  useTrailStore.getState().evictSession(sessionId);
  const remaining = useSessionsStore.getState().sessions.filter((s) => s.id !== sessionId);
  useSessionsStore.getState().setSessions(remaining);
  if (!isRemovingActive) return;

  const projs = useProjectsStore.getState().projects;
  const activePid = useProjectsStore.getState().activeProjectId;
  const proj = projs.find((p) => p.id === activePid) ?? projs[0];
  const fallback = (proj ? sessionsMatchingProject(remaining, proj)[0] : undefined) ?? remaining[0];
  if (fallback) {
    await loadSessionDetail(fallback.id);
  } else {
    const wp = useWorkspaceStore.getState().workspacePath;
    const mode = useSessionsStore.getState().mode;
    const created = await sessionsApi.createSession(proj?.path ?? (wp || undefined), mode, proj?.id);
    useSessionsStore.getState().setSessions([created]);
    await loadSessionDetail(created.id);
  }
}

export async function setMode(nextMode: RunMode): Promise<void> {
  const sess = useSessionsStore.getState();
  const prevMode = sess.mode;
  const cur = sess.activeSession;
  if (!cur) { sess.setMode(nextMode); return; }
  if (sess.isStreaming || cur.pending_interrupt) return;
  sess.setMode(nextMode);
  try {
    const updated = await sessionsApi.updateSession(cur.id, { mode: nextMode });
    if (useSessionsStore.getState().activeSession?.id === updated.id) useSessionsStore.getState().applyActiveSession(updated);
    else useSessionsStore.getState().upsertSession(updated);
  } catch (err) {
    if (useSessionsStore.getState().activeSession?.id === cur.id) useSessionsStore.getState().setMode(cur.mode ?? prevMode);
    useSessionsStore.getState().setStreamError(formatErrorMessage(err, "Failed to update execution mode"));
  }
}

export async function renameSession(sessionId: string, title: string): Promise<void> {
  const updated = await sessionsApi.updateSession(sessionId, { title });
  const sess = useSessionsStore.getState();
  if (sess.activeSession?.id === updated.id) sess.applyActiveSession(updated);
  else sess.upsertSession(updated);
}

export async function toggleSessionPin(sessionId: string, isPinned: boolean): Promise<void> {
  try {
    const updated = await sessionsApi.updateSession(sessionId, { is_pinned: isPinned });
    const sess = useSessionsStore.getState();
    if (sess.activeSession?.id === updated.id) sess.applyActiveSession(updated);
    else sess.upsertSession(updated);
  } catch (err) {
    useSessionsStore.getState().setStreamError(formatErrorMessage(err, "Failed to update session pin"));
  }
}

export async function renameProject(projectId: string, name: string): Promise<void> {
  const updated = await projectsApi.updateProject(projectId, { name });
  useProjectsStore.getState().upsertProject(updated);
  const ws = useWorkspaceStore.getState();
  if (ws.workspacePath === updated.path && ws.workspaceInfo) {
    ws.setWorkspace(updated.path, { ...ws.workspaceInfo, name: updated.name });
  }
}

export async function toggleProjectPin(projectId: string, isPinned: boolean): Promise<void> {
  try {
    const updated = await projectsApi.updateProject(projectId, { is_pinned: isPinned });
    useProjectsStore.getState().upsertProject(updated);
  } catch (err) {
    useSessionsStore.getState().setStreamError(formatErrorMessage(err, "Failed to update project pin"));
  }
}

export async function loadOlderMessages(): Promise<void> {
  const sess = useSessionsStore.getState();
  const session = sess.activeSession;
  const oldest = sess.messages.find((m) => !m.id.startsWith("local-"));
  if (!session || loadingOlder || !sess.hasMoreMessages || !oldest) return;
  loadingOlder = true;
  sess.setIsLoadingOlderMessages(true);
  try {
    const page = await sessionsApi.listMessagesPage(session.id, oldest.id, 20);
    if (useSessionsStore.getState().activeSession?.id !== session.id) return;
    useSessionsStore.getState().setMessages(mergeMessagePage(useSessionsStore.getState().messages, page.messages));
    useSessionsStore.getState().setHasMoreMessages(page.has_more);
  } catch (err) {
    if (useSessionsStore.getState().activeSession?.id === session.id) {
      useSessionsStore.getState().setStreamError(formatErrorMessage(err, "Failed to load older messages"));
    }
  } finally {
    loadingOlder = false;
    useSessionsStore.getState().setIsLoadingOlderMessages(false);
  }
}

export async function revertFromMessage(messageId: string): Promise<void> {
  const sess = useSessionsStore.getState();
  const session = sess.activeSession;
  if (!session || sess.isStreaming) return;
  sess.setStreamError(null);
  try {
    const res = await sessionsApi.revertSessionTurn(session.id, messageId);
    if (useSessionsStore.getState().activeSession?.id !== session.id) return;
    sess.applyActiveSession(res.session);
    sess.setMessages(res.messages);
    sess.setHasMoreMessages(res.has_more_messages);
    if (res.rewound_user_prompt) {
      sess.setComposerDraft(res.rewound_user_prompt);
      sess.setRewoundDraft({ text: res.rewound_user_prompt, seq: Date.now() });
    }
    useWorkspaceStore.getState().bumpTreeRevision();
    const [artBundle, diffData] = await Promise.all([
      artifactsApi.listArtifacts(session.id).catch(() => null),
      session.workspace_path ? workspaceApi.getWorkspaceDiff(session.workspace_path).catch(() => null) : Promise.resolve(null),
    ]);
    if (useSessionsStore.getState().activeSession?.id !== session.id) return;
    if (artBundle) useArtifactsStore.getState().setArtifacts(artBundle);
    if (diffData) useWorkspaceStore.getState().setDiff(diffData);
  } catch (err) {
    useSessionsStore.getState().setStreamError(formatErrorMessage(err, "Failed to revert turn"));
    throw err;
  }
}

export async function compactSession(focus?: string): Promise<void> {
  const sess = useSessionsStore.getState();
  const session = sess.activeSession;
  if (!session || sess.isStreaming || sess.isCompacting) return;
  if (session.pending_interrupt) {
    sess.setStreamError("Resolve the pending approval or question before running /compact.");
    return;
  }
  const settings = useAgentStore.getState().settings;
  if (!isLLMConfigured(settings)) {
    useWorkbenchUiStore.getState().openSettings();
    sess.setStreamError("Configure Endpoint URL, Model ID, and API Key in Settings.");
    return;
  }
  sess.setStreamError(null);
  sess.setIsCompacting(true);
  try {
    const res = await sessionsApi.compactSession(session.id, focus, settings);
    if (useSessionsStore.getState().activeSession?.id !== session.id) return;
    const latest = useSessionsStore.getState();
    latest.applyActiveSession(res.session);
    latest.appendMessages([res.summary_message]);
  } catch (err) {
    if (err instanceof ApiError && err.code === "LLM_SETTINGS_REQUIRED") {
      useWorkbenchUiStore.getState().openSettings();
    }
    useSessionsStore.getState().setStreamError(formatErrorMessage(err, "Failed to compact conversation"));
  } finally {
    useSessionsStore.getState().setIsCompacting(false);
  }
}
