import { formatErrorMessage } from "@/shared/errors";
import { useAgentStore, useMcpStore } from "@/features/agent";
import { artifactsApi, type ArtifactKind, useArtifactsStore } from "@/features/agent";
import { projectsApi, useProjectsStore } from "@/features/workspace";
import { exportSessionAsMarkdown, type Session, sessionsApi, useSessionsStore } from "@/features/sessions";
import { useSkillsStore } from "@/features/skills";
import { useTrailStore } from "@/features/trail";
import { useWorkspaceStore, workspaceApi } from "@/features/workspace";
import { useWorkbenchUiStore } from "@/app/workbenchUiStore";
import {
  ensureProjectSession,
  loadSessionDetail,
  projectForSession,
  resetActiveSessionView,
  resetLifecycleCounters,
  selectSession,
  sessionMatchesProject,
} from "./sessionLifecycle";
import { abortAllBtwStreams, dismissBtwQuestion } from "./sideActions";
import { abortActiveStream, abortAllStreams, abortSessionStream, setAttentionSelectHandler } from "./streamCoordinator";

export * from "./queueActions";
export * from "./sessionLifecycle";
export * from "./sideActions";
export {
  abortActiveStream, abortAllStreams, abortSessionStream, dispatchTurnForSession,
  resumeInterrupt, sendMessage, stopStream,
} from "./streamCoordinator";

setAttentionSelectHandler((sessionId) => void selectSession(sessionId));

export async function bootstrapWorkbench(isMounted: () => boolean = () => true): Promise<void> {
  useAgentStore.getState().hydrateSettings();
  try {
    const [projList, sessionList] = await Promise.all([projectsApi.listProjects(), sessionsApi.listSessions()]);
    if (!isMounted()) return;
    useProjectsStore.getState().setProjects(projList);
    if (sessionList.length > 0) {
      useSessionsStore.getState().setSessions(sessionList);
      const matched = projectForSession(projList, sessionList[0]) ?? projList[0];
      if (matched) useProjectsStore.getState().setActiveProjectId(matched.id);
      await loadSessionDetail(sessionList[0].id, projList);
    } else if (projList.length > 0) {
      useProjectsStore.getState().setActiveProjectId(projList[0].id);
      const created = await sessionsApi.createSession(projList[0].path, "approve", projList[0].id);
      if (!isMounted()) return;
      useSessionsStore.getState().setSessions([created]);
      await loadSessionDetail(created.id, projList);
    } else {
      const defaultWs = await workspaceApi.getDefaultWorkspace();
      if (!isMounted()) return;
      const createdProj = await projectsApi.createProject(defaultWs.path);
      const createdSess = await sessionsApi.createSession(createdProj.path, "approve", createdProj.id);
      if (!isMounted()) return;
      useProjectsStore.getState().setProjects([createdProj]);
      useProjectsStore.getState().setActiveProjectId(createdProj.id);
      useSessionsStore.getState().setSessions([createdSess]);
      await loadSessionDetail(createdSess.id, [createdProj]);
    }
  } catch (err) {
    if (isMounted()) useSessionsStore.getState().setStreamError(formatErrorMessage(err, "Failed to initialize workspace"));
  }
}

export async function selectProject(projectId: string): Promise<void> {
  const projs = useProjectsStore.getState().projects;
  const pid = useProjectsStore.getState().activeProjectId;
  const cur = useSessionsStore.getState().activeSession;
  const targetProj = projs.find((p) => p.id === projectId);
  if (!targetProj || (targetProj.id === pid && cur && sessionMatchesProject(cur, targetProj))) return;
  resetActiveSessionView();
  useWorkbenchUiStore.getState().setRightDrawerTab("files");
  useWorkspaceStore.getState().bumpTreeRevision();
  await ensureProjectSession(targetProj, useSessionsStore.getState().sessions);
}

export async function addProject(path: string): Promise<void> {
  useWorkspaceStore.getState().setWorkspaceError(null);
  resetActiveSessionView();
  const createdProj = await projectsApi.createProject(path);
  const nextProjects = [createdProj, ...useProjectsStore.getState().projects.filter((p) => p.id !== createdProj.id)];
  useProjectsStore.getState().setProjects(nextProjects);
  useWorkbenchUiStore.getState().setRightDrawerTab("files");
  useWorkspaceStore.getState().bumpTreeRevision();
  await ensureProjectSession(createdProj, useSessionsStore.getState().sessions, nextProjects);
}

export async function removeProject(projectId: string, deleteWorkspace = false): Promise<void> {
  const projs = useProjectsStore.getState().projects;
  const pid = useProjectsStore.getState().activeProjectId;
  const ss = useSessionsStore.getState().sessions;
  const targetProj = projs.find((p) => p.id === projectId);
  const cur = useSessionsStore.getState().activeSession;
  const isRemovingActive = pid === projectId || Boolean(cur && (cur.project_id === projectId || (targetProj && sessionMatchesProject(cur, targetProj))));
  const matchingIds = ss
    .filter((s) => s.project_id === projectId || (targetProj && !s.project_id && s.workspace_path === targetProj.path))
    .map((s) => s.id);
  await Promise.all(matchingIds.map((sid) => abortSessionStream(sid, { forDelete: true })));

  try { await projectsApi.deleteProject(projectId, { deleteWorkspace }); }
  catch (err) { useSessionsStore.getState().setStreamError(formatErrorMessage(err, "Failed to remove project")); throw err; }
  if (isRemovingActive) resetActiveSessionView();
  for (const sid of matchingIds) {
    useSessionsStore.getState().evictSession(sid);
    dismissBtwQuestion(sid);
    useTrailStore.getState().evictSession(sid);
  }
  const remProj = projs.filter((p) => p.id !== projectId);
  const remSess = ss.filter((s) => s.project_id !== projectId && !(targetProj && !s.project_id && s.workspace_path === targetProj.path));
  useProjectsStore.getState().setProjects(remProj);
  useSessionsStore.getState().setSessions(remSess);
  if (!isRemovingActive) return;
  if (remProj[0]) {
    await ensureProjectSession(remProj[0], remSess, remProj);
  } else {
    const refreshed = await projectsApi.listProjects();
    useProjectsStore.getState().setProjects(refreshed);
    if (refreshed[0]) await ensureProjectSession(refreshed[0], [], refreshed);
  }
}

export async function revertDiffFiles(files?: string[]): Promise<void> {
  const targetPath = useWorkspaceStore.getState().workspacePath;
  if (!targetPath || useSessionsStore.getState().isStreaming) return;
  useSessionsStore.getState().setStreamError(null);
  try {
    const diffData = await workspaceApi.revertWorkspaceDiff(targetPath, files);
    if (useWorkspaceStore.getState().workspacePath === targetPath) {
      useWorkspaceStore.getState().setDiff(diffData);
      useWorkspaceStore.getState().bumpTreeRevision();
    }
    const session = useSessionsStore.getState().activeSession;
    if (session) {
      const artBundle = await artifactsApi.listArtifacts(session.id).catch(() => null);
      if (artBundle && useSessionsStore.getState().activeSession?.id === session.id) {
        useArtifactsStore.getState().setArtifacts(artBundle);
      }
    }
  } catch (err) {
    useSessionsStore.getState().setStreamError(formatErrorMessage(err, "Failed to revert workspace diff"));
    throw err;
  }
}

export async function jumpToDiffHunk(path: string, hunkName?: string): Promise<void> {
  useWorkspaceStore.getState().setDiffFocus({ path, hunkName });
  useWorkbenchUiStore.getState().setRightDrawerTab("diff");
  await useWorkspaceStore.getState().refreshDiff();
}

export async function saveArtifactToWorkspace(kind: ArtifactKind, relativePath: string): Promise<string> {
  const session = useSessionsStore.getState().activeSession;
  if (!session) throw new Error("No active session");
  const res = await artifactsApi.saveArtifactToWorkspace(session.id, kind, useWorkspaceStore.getState().workspacePath, relativePath);
  useWorkspaceStore.getState().bumpTreeRevision();
  await useWorkspaceStore.getState().refreshDiff();
  return res.saved_path;
}

export async function exportSessionMarkdown(session: Session): Promise<void> {
  const s = useSessionsStore.getState();
  if (s.activeSession?.id === session.id && !s.hasMoreMessages) {
    exportSessionAsMarkdown(session, s.messages);
    return;
  }
  const detail = await sessionsApi.getSession(session.id, 500);
  exportSessionAsMarkdown(detail.session, detail.messages);
}

export function resetAllStores(): void {
  abortAllBtwStreams();
  abortAllStreams();
  abortActiveStream();
  resetLifecycleCounters();
  useProjectsStore.getState().reset();
  useWorkspaceStore.getState().reset();
  useSessionsStore.getState().reset();
  useAgentStore.getState().reset();
  useMcpStore.getState().reset();
  useTrailStore.getState().reset();
  useArtifactsStore.getState().reset();
  useSkillsStore.getState().reset();
  useWorkbenchUiStore.getState().reset();
}
