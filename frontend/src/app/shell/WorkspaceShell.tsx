import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  AppShell, Drawer, Layout, LayoutContent, LayoutPanel,
  ResizeHandle, Spinner, useResizable, VStack,
} from "@astryxdesign/core";
import { useHotkeys } from "@astryxdesign/core/hooks";
import { useColorMode } from "@/shared/colorMode";
import { isLLMConfigured, resolveContextWindow } from "@/shared/settings";
import { useMediaQuery } from "@/shared/ui";
import { useAgentStore, useArtifactsStore } from "@/features/agent";
import { LazyAgentTrailView } from "@/features/trail";
import {
  type Project, projectsApi, useProjectsStore, useWorkspaceStore, workspaceApi,
} from "@/features/workspace";
import {
  MessageStream, SessionApprovalBanners, SessionComposerDock, type Session,
  useSessionsStore, type WorkspaceKind, type WorktreeDeleteChoice,
} from "@/features/sessions";
import { useSkillsStore } from "@/features/skills";
import {
  compactSession, createNewSession, dismissBtwQuestion, editQueuedMessage, enqueueMessage, exportSessionMarkdown,
  forkSessionAt, jumpToDiffHunk, loadOlderMessages, openWorkspaceFilePreview,
  removeQueuedMessage, removeSession, resumeInterrupt, revertFromMessage,
  runBtwQuestion, selectProject, selectSession, sendMessage, sendQueuedMessageNow, sendReviewFeedbackToSource,
  setMode, setSessionWorkspaceMode, startFreshReviewSession, steerMessage, steerQueuedMessage, stopBtwQuestion,
  stopStream, toggleProjectPin, toggleSessionPin, uploadSessionImageAttachment,
} from "@/app/orchestration/workbenchActions";
import { useWorkbenchUiStore, type WorkspaceView } from "@/app/workbenchUiStore";
import { RightInspectorDrawer } from "./RightInspectorDrawer";
import { SidebarNav } from "./SidebarNav";
import { type DrawerKey, WorkspaceHeader } from "./WorkspaceHeader";
import { type RenameTarget, WorkspaceShellDialogs } from "./WorkspaceShellDialogs";

const handleSteerDraft = (content: string) => steerMessage(content);
const handleForkDefault = (title?: string) => forkSessionAt(undefined, title);
const handleForkMessage = (mid: string) => forkSessionAt(mid);
const handleCreateSessionForProject = (pid: string) => void createNewSession(pid);
const handleSelectSessionById = (sid: string) => void selectSession(sid);
const handleSelectProjectById = (pid: string) => void selectProject(pid);
const handleToggleProjectPinItem = (project: Project) => void toggleProjectPin(project.id, !project.is_pinned);
const handleToggleSessionPinItem = (session: Session) => void toggleSessionPin(session.id, !session.is_pinned);
const handleExportSessionItem = (session: Session) => void exportSessionMarkdown(session);
const handleOpenMentionedFile = (rp: string) => void openWorkspaceFilePreview(rp);
const handleJumpToDiffPath = (fp: string) => void jumpToDiffHunk(fp);
const handleOpenCommandPalette = () => useWorkbenchUiStore.getState().openCommandPalette();
const handleOpenAddProject = () => useWorkbenchUiStore.getState().openAddProject();
const handleOpenSettings = () => useWorkbenchUiStore.getState().openSettings();
const handleFocusTrailRoot = () => useWorkbenchUiStore.getState().focusTrailNode("");
const handleCloseRightDrawer = () => useWorkbenchUiStore.getState().setRightDrawerTab(null);
const handleChangeWorkspaceView = (view: WorkspaceView) => useWorkbenchUiStore.getState().setWorkspaceView(view);

export function WorkspaceShell() {
  const projects = useProjectsStore((s) => s.projects);
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const workspacePath = useWorkspaceStore((s) => s.workspacePath);
  const workspaceInfo = useWorkspaceStore((s) => s.workspaceInfo);
  const workspaceError = useWorkspaceStore((s) => s.workspaceError);
  const dirtyCount = useWorkspaceStore((s) => s.diff?.files.length ?? 0);
  const sessions = useSessionsStore((s) => s.sessions);
  const activeSession = useSessionsStore((s) => s.activeSession);
  const messages = useSessionsStore((s) => s.messages);
  const turnDurationsMs = useSessionsStore((s) => s.turnDurationsMs);
  const isStreaming = useSessionsStore((s) => s.isStreaming);
  const mode = useSessionsStore((s) => s.mode);
  const streamError = useSessionsStore((s) => s.streamError);
  const sessionNotice = useSessionsStore((s) =>
    s.activeSession ? (s.noticeBySession[s.activeSession.id] ?? null) : null,
  );
  const unreadAttentionBySession = useSessionsStore((s) => s.unreadAttentionBySession);
  const clearSessionNotice = useSessionsStore((s) => s.clearSessionNotice);
  const settings = useAgentStore((s) => s.settings);
  const artifacts = useArtifactsStore((s) => s.artifacts);
  const setActiveArtifactTab = useArtifactsStore((s) => s.setActiveArtifactTab);
  const installedSkills = useSkillsStore((s) => s.installedSkills);
  const enabledSkills = useMemo(
    () => installedSkills.filter((s) => s.enabled !== false),
    [installedSkills],
  );

  const rightDrawerTab = useWorkbenchUiStore((s) => s.rightDrawerTab);
  const workspaceView: WorkspaceView = useWorkbenchUiStore((s) => s.workspaceView ?? "chat");
  const settingsOpen = useWorkbenchUiStore((s) => s.settingsTab !== null);
  const trailFocusNode = useWorkbenchUiStore((s) => s.trailFocusNode);

  const { effectiveDark, toggleColorMode } = useColorMode();
  const isCompactShell = useMediaQuery("(max-width: 767px)");
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [pendingSessionDelete, setPendingSessionDelete] = useState<Session | null>(null);
  const [pendingProjectDelete, setPendingProjectDelete] = useState<Project | null>(null);
  const [renameTarget, setRenameTarget] = useState<RenameTarget>(null);
  const [isConfirmBusy, setIsConfirmBusy] = useState(false);
  const [isSwitchingWorkspaceMode, setIsSwitchingWorkspaceMode] = useState(false);
  const [mergeDialogOpen, setMergeDialogOpen] = useState(false);

  useEffect(() => { if (!isCompactShell) setMobileSidebarOpen(false); }, [isCompactShell]);

  useHotkeys([
    { keys: "mod+k", allowInInputs: true, onPress: () => useWorkbenchUiStore.getState().toggleCommandPalette() },
  ]);

  const handleConfirmSessionDelete = async () => {
    if (!pendingSessionDelete || isConfirmBusy) return;
    setIsConfirmBusy(true);
    try { await removeSession(pendingSessionDelete.id); }
    catch { /* Surfaced via sessions streamError */ }
    finally { setPendingSessionDelete(null); setIsConfirmBusy(false); }
  };

  const handleConfirmWorktreeDelete = async (choice: WorktreeDeleteChoice) => {
    const pending = useWorkbenchUiStore.getState().pendingWorktreeDelete;
    if (!pending || isConfirmBusy) return;
    setIsConfirmBusy(true);
    try { await removeSession(pending.sessionId, choice); }
    catch { /* Surfaced via sessions streamError */ }
    finally { useWorkbenchUiStore.getState().setPendingWorktreeDelete(null); setIsConfirmBusy(false); }
  };

  const handleSetWorkspaceMode = useCallback(async (kind: WorkspaceKind) => {
    const cur = useSessionsStore.getState().activeSession;
    if (!cur || isSwitchingWorkspaceMode) return;
    setIsSwitchingWorkspaceMode(true);
    try { await setSessionWorkspaceMode(cur.id, kind); }
    finally { setIsSwitchingWorkspaceMode(false); }
  }, [isSwitchingWorkspaceMode]);

  const sidebarResizable = useResizable({ defaultSize: 280, minSize: 220, maxSize: 520, autoSaveId: "layout.sidebar.width" });
  const drawerResizable = useResizable({ defaultSize: 460, minSize: 340, maxSize: 720, autoSaveId: "layout.drawer.width" });

  const hasWalkthroughPlan = Boolean(
    !artifacts.artifacts.some((a) => a.kind === "walkthrough") &&
      (artifacts.walkthrough_plan?.chunks.length || artifacts.walkthrough_plan?.other_files.length),
  );
  const artifactCount = artifacts.artifacts.length + (hasWalkthroughPlan ? 1 : 0);

  const toggleDrawer = useCallback((tab: DrawerKey) => {
    const uiState = useWorkbenchUiStore.getState();
    const next = uiState.rightDrawerTab === tab ? null : tab;
    uiState.setRightDrawerTab(next);
    if (next === "diff") void useWorkspaceStore.getState().refreshDiff();
    if (next === "artifacts") void useArtifactsStore.getState().refreshArtifacts(useSessionsStore.getState().activeSession?.id);
  }, []);

  const configured = isLLMConfigured(settings);
  const contextWindowLimit = resolveContextWindow(settings);

  const displayProjects = useMemo<Project[]>(
    () =>
      projects.length > 0
        ? projects
        : workspacePath
          ? [{
              id: activeProjectId ?? "default",
              name: workspaceInfo?.name ?? workspacePath.split("/").pop() ?? "Workspace",
              path: workspacePath,
              is_git_repo: workspaceInfo?.is_git_repo ?? false,
              branch: workspaceInfo?.branch ?? "",
              created_at: "",
              updated_at: "",
            }]
          : [],
    [projects, workspacePath, activeProjectId, workspaceInfo],
  );

  const closeMobileNav = useCallback(() => setMobileSidebarOpen(false), []);
  const openMobileNav = useCallback(() => setMobileSidebarOpen(true), []);
  const openMergeDialog = useCallback(() => setMergeDialogOpen(true), []);
  const requestRenameProject = useCallback((project: Project) => setRenameTarget({ kind: "project", item: project }), []);
  const requestRenameSession = useCallback((session: Session) => setRenameTarget({ kind: "session", item: session }), []);
  const requestDeleteProject = useCallback((project: Project) => setPendingProjectDelete(project), []);
  const requestDeleteSession = useCallback((session: Session) => setPendingSessionDelete(session), []);

  const sidebarNode = (
    <SidebarNav
      displayProjects={displayProjects}
      canDeleteProject={projects.length > 1}
      activeProjectId={activeProjectId}
      workspacePath={workspacePath}
      workspaceError={workspaceError}
      sessions={sessions}
      activeSessionId={activeSession?.id ?? null}
      unreadAttentionBySession={unreadAttentionBySession}
      settingsOpen={settingsOpen}
      effectiveDark={effectiveDark}
      onToggleColorMode={toggleColorMode}
      onCloseMobileNav={closeMobileNav}
      onOpenCommandPalette={handleOpenCommandPalette}
      onOpenAddProject={handleOpenAddProject}
      onCreateSession={handleCreateSessionForProject}
      onSelectSession={handleSelectSessionById}
      onSelectProject={handleSelectProjectById}
      onRequestRenameProject={requestRenameProject}
      onTogglePinProject={handleToggleProjectPinItem}
      onRequestDeleteProject={requestDeleteProject}
      onRequestRenameSession={requestRenameSession}
      onTogglePinSession={handleToggleSessionPinItem}
      onExportSession={handleExportSessionItem}
      onRequestDeleteSession={requestDeleteSession}
      onOpenSettings={handleOpenSettings}
    />
  );

  const activeSessionId = activeSession?.id ?? null;
  const activeTitle = activeSession?.title ?? "New Session";
  const pendingInterrupt = activeSession?.pending_interrupt;
  const activeProject = projects.find((p) => p.id === (activeSession?.project_id ?? activeProjectId));
  const showWorkspacePicker = Boolean(
    activeSession && messages.length === 0 && !isStreaming && !pendingInterrupt
      && (workspaceInfo?.is_git_repo || activeProject?.is_git_repo),
  );
  const workspaceKind: WorkspaceKind = activeSession?.workspace_kind ?? "local";
  const dismissNotice = useMemo(
    () => (activeSessionId ? () => clearSessionNotice(activeSessionId) : undefined),
    [activeSessionId, clearSessionNotice],
  );
  const openArtifactsPlan = useCallback(() => {
    setActiveArtifactTab("implementation_plan");
    useWorkbenchUiStore.getState().setRightDrawerTab("artifacts");
  }, [setActiveArtifactTab]);

  const onSearchMentionPaths = useMemo(
    () =>
      workspacePath
        ? (q: string, sig?: AbortSignal) => workspaceApi.listMentionPaths(workspacePath, q, 40, sig)
        : undefined,
    [workspacePath],
  );

  const composerProps = useMemo(
    () => ({
      availableSkills: enabledSkills,
      contextWindowLimit,
      workspaceKind,
      showWorkspaceModePicker: showWorkspacePicker,
      isSwitchingWorkspaceMode,
      onSetWorkspaceMode: handleSetWorkspaceMode,
      onSetMode: setMode,
      onSendMessage: sendMessage,
      onCompactSession: compactSession,
      onEnqueueMessage: enqueueMessage,
      onSteerMessage: handleSteerDraft,
      onSteerQueuedMessage: steerQueuedMessage,
      onSendQueuedMessageNow: sendQueuedMessageNow,
      onEditQueuedMessage: editQueuedMessage,
      onRemoveQueuedMessage: removeQueuedMessage,
      onStopStream: stopStream,
      onResumeInterrupt: resumeInterrupt,
      onSearchMentionPaths,
      onUploadAttachment: uploadSessionImageAttachment,
      onAskBtw: runBtwQuestion,
      onForkSession: handleForkDefault,
      onStartReview: startFreshReviewSession,
    }),
    [
      enabledSkills, contextWindowLimit, workspaceKind, showWorkspacePicker,
      isSwitchingWorkspaceMode, handleSetWorkspaceMode, onSearchMentionPaths,
    ],
  );

  const renderMessageStream = () => (
    <MessageStream
      composerProps={composerProps} workspacePath={workspacePath} isLlmConfigured={configured}
      isArtifactsDrawerOpen={rightDrawerTab === "artifacts"} onLoadOlderMessages={loadOlderMessages}
      onRevertFromMessage={revertFromMessage} onOpenSettings={handleOpenSettings}
      onOpenPlanArtifact={openArtifactsPlan} onInspectTrail={handleFocusTrailRoot}
      onForkFromMessage={handleForkMessage}
      onSendReviewToSource={sendReviewFeedbackToSource}
      onOpenMentionedFile={handleOpenMentionedFile}
      onStopBtw={stopBtwQuestion} onDismissBtw={dismissBtwQuestion}
      sessionNotice={sessionNotice} onDismissNotice={dismissNotice}
    />
  );

  const renderTrail = () => (
    <Suspense fallback={<VStack padding={6} hAlign="center" vAlign="center" height="100%"><Spinner size="sm" shade="subtle" /></VStack>}>
      <LazyAgentTrailView
        workspacePath={workspacePath} workspaceInfo={workspaceInfo}
        activeProjectId={activeProjectId} activeSession={activeSession}
        messages={messages} turnDurationsMs={turnDurationsMs}
        isStreaming={isStreaming} mode={mode} streamError={streamError}
        isRightDrawerOpen={rightDrawerTab !== null} trailFocusNode={trailFocusNode}
        contextWindowLimit={contextWindowLimit} installedSkills={enabledSkills}
        fetchProjectMemory={projectsApi.getProjectMemory}
        onCloseRightDrawer={handleCloseRightDrawer} onJumpToDiff={handleJumpToDiffPath}
        footerContent={
          <VStack gap={2} width="100%">
            <SessionApprovalBanners
              pendingInterrupt={pendingInterrupt} isArtifactsDrawerOpen={rightDrawerTab === "artifacts"}
              isStreaming={isStreaming} workspacePath={workspacePath}
              onResumeInterrupt={(d) => resumeInterrupt(d)} onOpenPlanArtifact={openArtifactsPlan}
            />
            <SessionComposerDock
              composerProps={composerProps} sessionNotice={sessionNotice} showLiveTodos={false}
              onDismissNotice={dismissNotice}
              onStopBtw={stopBtwQuestion} onDismissBtw={dismissBtwQuestion}
            />
          </VStack>
        }
      />
    </Suspense>
  );

  const inspectorDrawerNode = (
    <RightInspectorDrawer
      rightDrawerTab={rightDrawerTab} activeSessionId={activeSessionId}
      isStreaming={isStreaming} isPlanReviewPending={pendingInterrupt?.kind === "plan_review"}
      onClose={handleCloseRightDrawer}
    />
  );

  return (
    <AppShell height="fill">
      <Layout
        height="fill" padding={0}
        start={isCompactShell ? undefined : (
          <>
            <LayoutPanel resizable={sidebarResizable} padding={0} isScrollable={false} role="navigation" label="Side navigation">{sidebarNode}</LayoutPanel>
            <ResizeHandle resizable={sidebarResizable} direction="horizontal" hasDivider isAlwaysVisible label="Resize projects sidebar" />
          </>
        )}
        content={
          <LayoutContent padding={0} isScrollable={false}>
            <Layout
              height="fill"
              header={
                <WorkspaceHeader
                  isCompactShell={isCompactShell}
                  activeTitle={activeTitle}
                  workspacePath={workspacePath}
                  workspaceKind={workspaceKind}
                  worktreeBranch={activeSession?.worktree_branch}
                  worktreePath={activeSession?.workspace_path}
                  isMergeDisabled={isStreaming || Boolean(pendingInterrupt)}
                  workspaceView={workspaceView}
                  rightDrawerTab={rightDrawerTab}
                  dirtyCount={dirtyCount}
                  artifactCount={artifactCount}
                  onOpenMobileSidebar={openMobileNav}
                  onOpenMergeDialog={openMergeDialog}
                  onOpenCommandPalette={handleOpenCommandPalette}
                  onFocusTrail={handleFocusTrailRoot}
                  onChangeWorkspaceView={handleChangeWorkspaceView}
                  onToggleDrawer={toggleDrawer}
                  onOpenSettings={handleOpenSettings}
                />
              }
              content={
                <LayoutContent padding={0} isScrollable={false}>
                  <VStack width="100%" height="100%" minHeight={0}>
                    {workspaceView === "trail" ? renderTrail() : renderMessageStream()}
                  </VStack>
                </LayoutContent>
              }
              end={!isCompactShell && rightDrawerTab ? (
                <>
                  <ResizeHandle resizable={drawerResizable} isReversed hasDivider isAlwaysVisible label="Resize right panel" />
                  <LayoutPanel resizable={drawerResizable} padding={0} isScrollable label="Inspector drawer">{inspectorDrawerNode}</LayoutPanel>
                </>
              ) : undefined}
            />
          </LayoutContent>
        }
      />
      {isCompactShell && (
        <>
          <Drawer isOpen={mobileSidebarOpen} onOpenChange={setMobileSidebarOpen} side="start" width={280} padding={0} label="Side navigation">{sidebarNode}</Drawer>
          <Drawer isOpen={Boolean(rightDrawerTab)} onOpenChange={(open) => { if (!open) handleCloseRightDrawer(); }} side="end" width={400} padding={0} label="Inspector drawer">{inspectorDrawerNode}</Drawer>
        </>
      )}
      <WorkspaceShellDialogs
        activeSession={activeSession}
        activeTitle={activeTitle}
        workspaceKind={workspaceKind}
        isStreaming={isStreaming}
        sessions={sessions}
        isConfirmBusy={isConfirmBusy}
        pendingSessionDelete={pendingSessionDelete}
        pendingProjectDelete={pendingProjectDelete}
        mergeDialogOpen={mergeDialogOpen}
        renameTarget={renameTarget}
        onCancelSessionDelete={() => setPendingSessionDelete(null)}
        onConfirmSessionDelete={() => void handleConfirmSessionDelete()}
        onConfirmWorktreeDelete={handleConfirmWorktreeDelete}
        onCloseMergeDialog={() => setMergeDialogOpen(false)}
        onCloseProjectDelete={() => setPendingProjectDelete(null)}
        onCloseRename={() => setRenameTarget(null)}
      />
    </AppShell>
  );
}
