import { Suspense, useEffect, useState } from "react";
import {
  AppShell, Badge, Button, Drawer, HStack, IconButton, Layout, LayoutContent,
  LayoutHeader, LayoutPanel, MoreMenu, ResizeHandle, SegmentedControl, SegmentedControlItem,
  Spinner, StackItem, StatusDot, Text, Toolbar, Tooltip, useResizable, VStack,
} from "@astryxdesign/core";
import { CodeBracketSquareIcon, DocumentTextIcon, FolderIcon, MoonIcon, SunIcon } from "@heroicons/react/24/outline";
import { useColorMode } from "@/shared/colorMode";
import { isLLMConfigured, resolveContextWindow } from "@/shared/settings";
import { ConfirmAlert, renderCompactIcon, useMediaQuery } from "@/shared/ui";
import { useAgentStore, useArtifactsStore } from "@/features/agent";
import { LazyAgentTrailView, summarizeToolTarget } from "@/features/trail";
import { LazyDeleteProjectDialog, type Project, projectsApi, useProjectsStore, useWorkspaceStore } from "@/features/workspace";
import {
  LazyWorktreeMergeDialog, MessageStream, SessionApprovalBanners, SessionComposerDock, type Session,
  useSessionsStore, type WorkspaceKind, WorktreeBadge,
  type WorktreeDeleteChoice, WorktreeDeleteDialog,
} from "@/features/sessions";
import { useSkillsStore } from "@/features/skills";
import {
  compactSession, createNewSession, editQueuedMessage, enqueueMessage, jumpToDiffHunk,
  loadOlderMessages, mergeSessionWorktree, removeProject, removeQueuedMessage, removeSession, resumeInterrupt,
  revertFromMessage, selectProject, selectSession, sendMessage, sendQueuedMessageNow, setMode,
  setSessionWorkspaceMode, steerMessage, steerQueuedMessage, stopStream,
} from "@/app/orchestration/workbenchActions";
import { type RightDrawerTab, useWorkbenchUiStore, type WorkspaceView } from "@/app/workbenchUiStore";
import { DRAWER_TITLES, RightInspectorDrawer } from "./RightInspectorDrawer";
import { sessionsForProject, SidebarNav } from "./SidebarNav";

type DrawerKey = Exclude<RightDrawerTab, null>;

const DRAWER_ICONS: Record<DrawerKey, typeof FolderIcon> = {
  files: FolderIcon,
  diff: CodeBracketSquareIcon,
  artifacts: DocumentTextIcon,
};

export function WorkspaceShell() {
  const projects = useProjectsStore((s) => s.projects);
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const workspacePath = useWorkspaceStore((s) => s.workspacePath);
  const workspaceInfo = useWorkspaceStore((s) => s.workspaceInfo);
  const workspaceError = useWorkspaceStore((s) => s.workspaceError);
  const diff = useWorkspaceStore((s) => s.diff);
  const sessions = useSessionsStore((s) => s.sessions);
  const activeSession = useSessionsStore((s) => s.activeSession);
  const messages = useSessionsStore((s) => s.messages);
  const turnDurationsMs = useSessionsStore((s) => s.turnDurationsMs);
  const isStreaming = useSessionsStore((s) => s.isStreaming);
  const streamingAssistant = useSessionsStore((s) => s.streamingAssistant);
  const mode = useSessionsStore((s) => s.mode);
  const streamError = useSessionsStore((s) => s.streamError);
  const noticeBySession = useSessionsStore((s) => s.noticeBySession);
  const clearSessionNotice = useSessionsStore((s) => s.clearSessionNotice);
  const settings = useAgentStore((s) => s.settings);
  const artifacts = useArtifactsStore((s) => s.artifacts);
  const setActiveArtifactTab = useArtifactsStore((s) => s.setActiveArtifactTab);
  const installedSkills = useSkillsStore((s) => s.installedSkills);
  const enabledSkills = installedSkills.filter((s) => s.enabled !== false);

  const ui = useWorkbenchUiStore();
  const { effectiveDark, toggleColorMode } = useColorMode();
  const isCompactShell = useMediaQuery("(max-width: 767px)");
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [pendingSessionDelete, setPendingSessionDelete] = useState<Session | null>(null);
  const [pendingProjectDelete, setPendingProjectDelete] = useState<Project | null>(null);
  const [isConfirmBusy, setIsConfirmBusy] = useState(false);
  const [isSwitchingWorkspaceMode, setIsSwitchingWorkspaceMode] = useState(false);
  const [mergeDialogOpen, setMergeDialogOpen] = useState(false);

  useEffect(() => { if (!isCompactShell) setMobileSidebarOpen(false); }, [isCompactShell]);

  const handleConfirmSessionDelete = async () => {
    if (!pendingSessionDelete || isConfirmBusy) return;
    setIsConfirmBusy(true);
    try { await removeSession(pendingSessionDelete.id); }
    catch { /* Surfaced via sessions streamError */ }
    finally { setPendingSessionDelete(null); setIsConfirmBusy(false); }
  };

  const handleConfirmWorktreeDelete = async (choice: WorktreeDeleteChoice) => {
    const pending = ui.pendingWorktreeDelete;
    if (!pending || isConfirmBusy) return;
    setIsConfirmBusy(true);
    try { await removeSession(pending.sessionId, choice); }
    catch { /* Surfaced via sessions streamError */ }
    finally { ui.setPendingWorktreeDelete(null); setIsConfirmBusy(false); }
  };

  const handleSetWorkspaceMode = async (kind: WorkspaceKind) => {
    if (!activeSession || isSwitchingWorkspaceMode) return;
    setIsSwitchingWorkspaceMode(true);
    try { await setSessionWorkspaceMode(activeSession.id, kind); }
    finally { setIsSwitchingWorkspaceMode(false); }
  };

  const sidebarResizable = useResizable({ defaultSize: 280, minSize: 220, maxSize: 520, autoSaveId: "layout.sidebar.width" });
  const drawerResizable = useResizable({ defaultSize: 460, minSize: 340, maxSize: 720, autoSaveId: "layout.drawer.width" });

  const dirtyCount = diff?.files.length ?? 0;
  const hasWalkthroughPlan = Boolean(
    !artifacts.artifacts.some((a) => a.kind === "walkthrough") &&
      (artifacts.walkthrough_plan?.chunks.length || artifacts.walkthrough_plan?.other_files.length),
  );
  const artifactCount = artifacts.artifacts.length + (hasWalkthroughPlan ? 1 : 0);
  const toggleDrawer = (tab: DrawerKey) => {
    const next = ui.rightDrawerTab === tab ? null : tab;
    ui.setRightDrawerTab(next);
    if (next === "diff") void useWorkspaceStore.getState().refreshDiff();
    if (next === "artifacts") void useArtifactsStore.getState().refreshArtifacts(activeSession?.id);
  };
  const configured = isLLMConfigured(settings);
  const themeLabel = effectiveDark ? "Switch to light mode" : "Switch to dark mode";
  const ThemeIcon = effectiveDark ? SunIcon : MoonIcon;

  const displayProjects: Project[] = projects.length > 0 ? projects : workspacePath ? [{
    id: activeProjectId ?? "default",
    name: workspaceInfo?.name ?? workspacePath.split("/").pop() ?? "Workspace",
    path: workspacePath, is_git_repo: workspaceInfo?.is_git_repo ?? false, branch: workspaceInfo?.branch ?? "",
    created_at: "", updated_at: "",
  }] : [];

  const liveActivityLabel = (() => {
    const pending = activeSession?.pending_interrupt;
    if (pending) return pending.kind === "user_question" ? "질문 응답 대기" : pending.kind === "plan_review" ? "계획 승인 대기" : "명령 승인 대기";
    if (!isStreaming || !streamingAssistant) return null;
    const running = [...streamingAssistant.toolCalls].reverse().find((t) => t.status === "running");
    if (running) return `${running.name}: ${summarizeToolTarget(running, workspacePath).slice(0, 28)}`;
    return streamingAssistant.content.trim().length > 0 ? "답변 생성 중" : "모델 추론 중";
  })();

  const sidebarNode = (
    <SidebarNav
      displayProjects={displayProjects} canDeleteProject={projects.length > 1} activeProjectId={activeProjectId}
      workspacePath={workspacePath} workspaceError={workspaceError} sessions={sessions} activeSessionId={activeSession?.id ?? null}
      skillsOpen={ui.skillsOpen} memoryOpen={ui.memoryOpen} settingsOpen={ui.settingsOpen}
      enabledSkillsCount={enabledSkills.length} isLlmConfigured={configured} modelName={settings.model} effectiveDark={effectiveDark}
      onCloseMobileNav={() => setMobileSidebarOpen(false)} onOpenAddProject={ui.openAddProject}
      onCreateSession={(pid) => void createNewSession(pid)} onSelectSession={(sid) => void selectSession(sid)}
      onSelectProject={(pid) => void selectProject(pid)}
      onRequestDeleteSession={(session) => setPendingSessionDelete(session)}
      onRequestDeleteProject={(project) => setPendingProjectDelete(project)}
      onOpenSkills={ui.openSkills} onOpenMemory={ui.openMemory} onOpenSettings={ui.openSettings} onToggleColorMode={toggleColorMode}
    />
  );

  const workspaceView: WorkspaceView = ui.workspaceView ?? "chat";
  const activeTitle = activeSession?.title ?? "New Session";
  const titleText = <Text type="label" weight="semibold" maxLines={1}>{activeTitle}</Text>;
  const pendingInterrupt = activeSession?.pending_interrupt;
  const activeProject = projects.find((p) => p.id === (activeSession?.project_id ?? activeProjectId));
  const showWorkspacePicker = Boolean(
    activeSession && messages.length === 0 && !isStreaming && !pendingInterrupt
      && (workspaceInfo?.is_git_repo || activeProject?.is_git_repo),
  );
  const workspaceKind: WorkspaceKind = activeSession?.workspace_kind ?? "local";
  const sessionNotice = activeSession ? (noticeBySession[activeSession.id] ?? null) : null;
  const dismissNotice = activeSession ? () => clearSessionNotice(activeSession.id) : undefined;
  const openArtifactsPlan = () => { setActiveArtifactTab("implementation_plan"); ui.setRightDrawerTab("artifacts"); };

  const confirmCopy = (() => {
    if (!pendingSessionDelete) return { title: "", description: "", actionLabel: "Delete Session" };
    const running = pendingSessionDelete.status === "running" || (activeSession?.id === pendingSessionDelete.id && isStreaming);
    return {
      title: `Delete session "${pendingSessionDelete.title}"?`,
      description: running ? "This session is currently running. Deleting it will stop the active run and permanently remove its conversation history, artifacts, and turn snapshots." : "This permanently deletes the conversation history, artifacts, and turn snapshots for this session.",
      actionLabel: "Delete Session",
    };
  })();

  const composerProps = {
    availableSkills: enabledSkills,
    contextWindowLimit: resolveContextWindow(settings),
    onSetMode: setMode, onSendMessage: sendMessage,
    onCompactSession: compactSession,
    onEnqueueMessage: enqueueMessage, onSteerMessage: (c: string) => steerMessage(c),
    onSteerQueuedMessage: steerQueuedMessage, onSendQueuedMessageNow: sendQueuedMessageNow,
    onEditQueuedMessage: editQueuedMessage, onRemoveQueuedMessage: removeQueuedMessage,
    onStopStream: stopStream, onResumeInterrupt: resumeInterrupt,
  };

  const renderMessageStream = () => (
    <MessageStream
      composerProps={composerProps} workspacePath={workspacePath} isLlmConfigured={configured}
      isArtifactsDrawerOpen={ui.rightDrawerTab === "artifacts"} onLoadOlderMessages={loadOlderMessages}
      onRevertFromMessage={revertFromMessage} onOpenSettings={ui.openSettings} onOpenPlanArtifact={openArtifactsPlan}
      workspaceKind={workspaceKind} showWorkspaceModePicker={showWorkspacePicker}
      isSwitchingWorkspaceMode={isSwitchingWorkspaceMode} onSetWorkspaceMode={handleSetWorkspaceMode}
      sessionNotice={sessionNotice} onDismissNotice={dismissNotice}
    />
  );

  const renderTrail = () => (
    <Suspense fallback={<VStack padding={6} hAlign="center" vAlign="center" height="100%"><Spinner size="sm" shade="subtle" /></VStack>}>
      <LazyAgentTrailView
        workspacePath={workspacePath} workspaceInfo={workspaceInfo}
        activeProjectId={activeProjectId} activeSession={activeSession} messages={messages}
        turnDurationsMs={turnDurationsMs} streamingAssistant={streamingAssistant} isStreaming={isStreaming}
        mode={mode} streamError={streamError} isRightDrawerOpen={ui.rightDrawerTab !== null}
        trailFocusNode={ui.trailFocusNode} installedSkills={enabledSkills}
        fetchProjectMemory={(pid) => projectsApi.getProjectMemory(pid)}
        onCloseRightDrawer={() => ui.setRightDrawerTab(null)} onJumpToDiff={(fp) => void jumpToDiffHunk(fp)}
        footerContent={
          <VStack gap={2} width="100%">
            <SessionApprovalBanners
              pendingInterrupt={pendingInterrupt}
              isArtifactsDrawerOpen={ui.rightDrawerTab === "artifacts"}
              isStreaming={isStreaming}
              workspacePath={workspacePath}
              onResumeInterrupt={(d) => resumeInterrupt(d)}
              onOpenPlanArtifact={openArtifactsPlan}
            />
            <SessionComposerDock
              composerProps={composerProps}
              sessionNotice={sessionNotice}
              onDismissNotice={dismissNotice}
              workspaceKind={workspaceKind}
              showWorkspaceModePicker={showWorkspacePicker}
              isSwitchingWorkspaceMode={isSwitchingWorkspaceMode}
              onSetWorkspaceMode={handleSetWorkspaceMode}
            />
          </VStack>
        }
      />
    </Suspense>
  );

  const inspectorDrawerNode = (
    <RightInspectorDrawer
      rightDrawerTab={ui.rightDrawerTab} activeSessionId={activeSession?.id ?? null}
      isStreaming={isStreaming} isPlanReviewPending={pendingInterrupt?.kind === "plan_review"}
      onClose={() => ui.setRightDrawerTab(null)}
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
                isCompactShell ? (
                  <LayoutHeader hasDivider padding={2}>
                    <HStack hAlign="between" vAlign="center" gap={2} width="100%">
                      <StackItem size="fill">
                        <HStack gap={2} vAlign="center" width="100%">
                          <StackItem size="static"><IconButton label="Open projects sidebar" variant="ghost" size="sm" icon={renderCompactIcon("menu")} onClick={() => setMobileSidebarOpen(true)} /></StackItem>
                          <StackItem size="fill">{activeTitle.length > 24 ? <Tooltip content={activeTitle} placement="below" hasHoverIndication={false}>{titleText}</Tooltip> : titleText}</StackItem>
                          {workspaceKind === "worktree" && activeSession?.worktree_branch && (
                            <StackItem size="static">
                              <WorktreeBadge
                                branch={activeSession.worktree_branch}
                                workspacePath={activeSession.workspace_path}
                                isDisabled={isStreaming || Boolean(pendingInterrupt)}
                                onMergeClick={() => setMergeDialogOpen(true)}
                              />
                            </StackItem>
                          )}
                        </HStack>
                      </StackItem>
                      <StackItem size="static">
                        <HStack gap={1} vAlign="center">
                          <IconButton label={themeLabel} tooltip={themeLabel} variant="ghost" size="sm" icon={renderCompactIcon(ThemeIcon)} onClick={toggleColorMode} />
                          <MoreMenu
                            label="Workspace tools" alignment="end" size="sm"
                            items={[
                              { label: workspaceView === "trail" ? "Chat" : "Trail", onClick: () => ui.setWorkspaceView(workspaceView === "trail" ? "chat" : "trail") },
                              { label: "Skills", onClick: ui.openSkills },
                              { label: "Memory", onClick: ui.openMemory },
                              { label: artifactCount > 0 ? `Artifacts (${artifactCount})` : "Artifacts", onClick: () => toggleDrawer("artifacts") },
                              { label: "Files", onClick: () => toggleDrawer("files") },
                              { label: dirtyCount > 0 ? `Diff (${dirtyCount})` : "Diff", onClick: () => toggleDrawer("diff") },
                            ]}
                          />
                        </HStack>
                      </StackItem>
                    </HStack>
                  </LayoutHeader>
                ) : (
                  <LayoutHeader padding={0}>
                    <Toolbar
                      label="Workspace header"
                      size="sm"
                      dividers={["bottom"]}
                      startContent={
                        <HStack gap={2} vAlign="center">
                          {activeTitle.length > 24 ? <Tooltip content={activeTitle} placement="below" hasHoverIndication={false}>{titleText}</Tooltip> : titleText}
                          {workspaceKind === "worktree" && activeSession?.worktree_branch && (
                            <WorktreeBadge
                              branch={activeSession.worktree_branch}
                              workspacePath={activeSession.workspace_path}
                              isDisabled={isStreaming || Boolean(pendingInterrupt)}
                              onMergeClick={() => setMergeDialogOpen(true)}
                            />
                          )}
                        </HStack>
                      }
                      centerContent={
                        <HStack gap={2} vAlign="center">
                          {liveActivityLabel && (
                            <Button
                              label={liveActivityLabel} tooltip="클릭하여 Trail에서 현재 실행 단계 보기" variant="secondary" size="sm"
                              icon={<StatusDot variant={isStreaming ? "accent" : "warning"} label="Active step" isPulsing={isStreaming} />}
                              onClick={() => ui.focusTrailNode("")}
                            />
                          )}
                          <SegmentedControl label="Workspace view" size="sm" value={workspaceView} onChange={(val) => ui.setWorkspaceView(val as WorkspaceView)}>
                            <SegmentedControlItem value="chat" label="Chat" />
                            <SegmentedControlItem value="trail" label="Trail" />
                          </SegmentedControl>
                        </HStack>
                      }
                      endContent={
                        <HStack gap={0.5} vAlign="center" role="group" aria-label="Right inspector panels">
                          {(["files", "diff", "artifacts"] as const).map((tab) => (
                            <Button
                              key={tab} label={DRAWER_TITLES[tab]} size="sm" variant={ui.rightDrawerTab === tab ? "secondary" : "ghost"}
                              icon={renderCompactIcon(DRAWER_ICONS[tab])}
                              endContent={tab === "diff" && dirtyCount > 0 ? <Badge label={String(dirtyCount)} variant="info" /> : tab === "artifacts" && artifactCount > 0 ? <Badge label={String(artifactCount)} variant="neutral" /> : undefined}
                              onClick={() => toggleDrawer(tab)}
                            />
                          ))}
                        </HStack>
                      }
                    />
                  </LayoutHeader>
                )
              }
              content={
                <LayoutContent padding={0} isScrollable={false}>
                  <VStack width="100%" height="100%" minHeight={0}>
                    {workspaceView === "trail" ? renderTrail() : renderMessageStream()}
                  </VStack>
                </LayoutContent>
              }
              end={!isCompactShell && ui.rightDrawerTab ? (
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
          <Drawer isOpen={Boolean(ui.rightDrawerTab)} onOpenChange={(open) => { if (!open) ui.setRightDrawerTab(null); }} side="end" width={400} padding={0} label="Inspector drawer">{inspectorDrawerNode}</Drawer>
        </>
      )}
      <ConfirmAlert
        isOpen={pendingSessionDelete !== null} isBusy={isConfirmBusy} title={confirmCopy.title}
        description={confirmCopy.description} actionLabel={confirmCopy.actionLabel}
        onCancel={() => setPendingSessionDelete(null)} onConfirm={() => void handleConfirmSessionDelete()}
      />
      <WorktreeDeleteDialog
        pending={ui.pendingWorktreeDelete}
        isBusy={isConfirmBusy}
        onClose={() => ui.setPendingWorktreeDelete(null)}
        onConfirmChoice={handleConfirmWorktreeDelete}
      />
      {mergeDialogOpen && activeSession && workspaceKind === "worktree" && (
        <Suspense fallback={null}>
          <LazyWorktreeMergeDialog
            isOpen={mergeDialogOpen}
            sessionId={activeSession.id}
            sessionTitle={activeTitle}
            onClose={() => setMergeDialogOpen(false)}
            onMerge={(params) => mergeSessionWorktree(activeSession.id, params)}
          />
        </Suspense>
      )}
      {pendingProjectDelete && (
        <Suspense fallback={null}>
          <LazyDeleteProjectDialog
            project={pendingProjectDelete}
            sessionCount={sessionsForProject(sessions, pendingProjectDelete).length}
            onClose={() => setPendingProjectDelete(null)}
            onConfirm={async (deleteWorkspace) => {
              if (pendingProjectDelete) await removeProject(pendingProjectDelete.id, deleteWorkspace);
            }}
          />
        </Suspense>
      )}
    </AppShell>
  );
}
