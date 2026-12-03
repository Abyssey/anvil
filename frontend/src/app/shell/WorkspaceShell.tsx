import { useEffect, useState } from "react";
import {
  AppShell, Badge, Button, ButtonGroup, Drawer, HStack, IconButton, Layout, LayoutContent,
  LayoutHeader, LayoutPanel, MoreMenu, ResizeHandle, SegmentedControl, SegmentedControlItem,
  StackItem, StatusDot, Text, Tooltip, useResizable, VStack,
} from "@astryxdesign/core";
import { MoonIcon, SunIcon } from "@heroicons/react/24/outline";
import { useColorMode } from "@/shared/colorMode";
import { isLLMConfigured } from "@/shared/settings";
import { ConfirmAlert, PlanReviewBanner, smIcon, useMediaQuery } from "@/shared/ui";
import { AgentTrailView, summarizeToolTarget, useAgentStore } from "@/features/agent";
import { useArtifactsStore } from "@/features/artifacts";
import { type Project, projectsApi, useProjectsStore } from "@/features/projects";
import { Composer, MessageStream, type Session, ShellApprovalCard, useSessionsStore } from "@/features/sessions";
import { useSkillsStore } from "@/features/skills";
import { useWorkspaceStore } from "@/features/workspace";
import {
  createNewSession, editQueuedMessage, enqueueMessage, jumpToDiffHunk, loadOlderMessages,
  removeProject, removeQueuedMessage, removeSession, resumeInterrupt, revertFromMessage,
  selectProject, selectSession, sendMessage, sendQueuedMessageNow, setMode,
  steerMessage, steerQueuedMessage, stopStream,
} from "@/app/orchestration/workbenchActions";
import { type RightDrawerTab, useWorkbenchUiStore, type WorkspaceView } from "@/app/stores/workbenchUiStore";
import { DRAWER_TITLES, RightInspectorDrawer } from "./RightInspectorDrawer";
import { sessionsForProject, SidebarNav } from "./SidebarNav";

type DrawerKey = Exclude<RightDrawerTab, null>;
type PendingConfirm = { kind: "session"; session: Session } | { kind: "project"; project: Project };
const EMPTY_STRINGS: string[] = [];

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
  const settings = useAgentStore((s) => s.settings);
  const artifacts = useArtifactsStore((s) => s.artifacts);
  const setActiveArtifactTab = useArtifactsStore((s) => s.setActiveArtifactTab);
  const installedSkills = useSkillsStore((s) => s.installedSkills);
  const pinnedSkills = useSkillsStore((s) => s.pinnedSkills ?? EMPTY_STRINGS);
  const unpinSkill = useSkillsStore((s) => s.unpinSkill);

  const ui = useWorkbenchUiStore();
  const { effectiveDark, toggleColorMode } = useColorMode();
  const isCompactShell = useMediaQuery("(max-width: 767px)");
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [isConfirmBusy, setIsConfirmBusy] = useState(false);

  useEffect(() => { if (!isCompactShell) setMobileSidebarOpen(false); }, [isCompactShell]);

  const handleConfirmDelete = async () => {
    if (!pendingConfirm || isConfirmBusy) return;
    setIsConfirmBusy(true);
    try {
      if (pendingConfirm.kind === "session") await removeSession(pendingConfirm.session.id);
      else await removeProject(pendingConfirm.project.id);
    } catch { /* Surfaced via sessions streamError */ } finally { setPendingConfirm(null); setIsConfirmBusy(false); }
  };

  const sidebarResizable = useResizable({ defaultSize: 280, minSize: 220, maxSize: 520, autoSaveId: "layout.sidebar.width" });
  const splitResizable = useResizable({ defaultSize: 540, minSize: 360, maxSize: 940, autoSaveId: "layout.split.chat_width" });
  const drawerResizable = useResizable({ defaultSize: 460, minSize: 340, maxSize: 720, autoSaveId: "layout.drawer.width" });

  const dirtyCount = diff?.files.length ?? 0;
  const artifactCount = artifacts.artifacts.length;
  const toggleDrawer = (tab: DrawerKey) => ui.setRightDrawerTab(ui.rightDrawerTab === tab ? null : tab);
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
      pinnedSkillsCount={pinnedSkills.length} isLlmConfigured={configured} modelName={settings.model} effectiveDark={effectiveDark}
      onCloseMobileNav={() => setMobileSidebarOpen(false)} onOpenAddProject={ui.openAddProject}
      onCreateSession={(pid) => void createNewSession(pid)} onSelectSession={(sid) => void selectSession(sid)}
      onSelectProject={(pid) => void selectProject(pid)}
      onRequestDeleteSession={(session) => setPendingConfirm({ kind: "session", session })}
      onRequestDeleteProject={(project) => setPendingConfirm({ kind: "project", project })}
      onOpenSkills={ui.openSkills} onOpenMemory={ui.openMemory} onOpenSettings={ui.openSettings} onToggleColorMode={toggleColorMode}
    />
  );

  const rawView: WorkspaceView = ui.workspaceView ?? "chat";
  const workspaceView: WorkspaceView = isCompactShell && rawView === "split" ? "chat" : rawView;
  const activeTitle = activeSession?.title ?? "New Session";
  const titleText = <Text type="label" weight="semibold" maxLines={1}>{activeTitle}</Text>;
  const pendingInterrupt = activeSession?.pending_interrupt;
  const openArtifactsPlan = () => { setActiveArtifactTab("implementation_plan"); ui.setRightDrawerTab("artifacts"); };

  const confirmCopy = (() => {
    if (!pendingConfirm) return { title: "", description: "", actionLabel: "Delete" };
    if (pendingConfirm.kind === "session") {
      const s = pendingConfirm.session;
      const running = s.status === "running" || (activeSession?.id === s.id && isStreaming);
      return {
        title: `Delete session "${s.title}"?`,
        description: running ? "This session is currently running. Deleting it will stop the active run and permanently remove its conversation history, artifacts, and turn snapshots." : "This permanently deletes the conversation history, artifacts, and turn snapshots for this session.",
        actionLabel: "Delete Session",
      };
    }
    const p = pendingConfirm.project;
    const n = sessionsForProject(sessions, p).length;
    return {
      title: `Remove project "${p.name}"?`,
      description: `This removes "${p.name}" along with ${n} ${n === 1 ? "session" : "sessions"} and its project memory. Local files on disk (${p.path}) will not be deleted.`,
      actionLabel: "Remove Project",
    };
  })();

  const composerProps = {
    pinnedSkills, onUnpinSkill: unpinSkill, onSetMode: setMode, onSendMessage: (c: string) => sendMessage(c),
    onEnqueueMessage: enqueueMessage, onSteerMessage: (c: string) => steerMessage(c),
    onSteerQueuedMessage: steerQueuedMessage, onSendQueuedMessageNow: sendQueuedMessageNow,
    onEditQueuedMessage: editQueuedMessage, onRemoveQueuedMessage: removeQueuedMessage,
    onStopStream: stopStream, onResumeInterrupt: resumeInterrupt,
  };

  const renderMessageStream = () => (
    <MessageStream
      {...composerProps} workspacePath={workspacePath} isLlmConfigured={configured}
      isArtifactsDrawerOpen={ui.rightDrawerTab === "artifacts"} onLoadOlderMessages={loadOlderMessages}
      onRevertFromMessage={revertFromMessage} onOpenSettings={ui.openSettings} onOpenPlanArtifact={openArtifactsPlan}
    />
  );

  const renderTrail = (embeddedInSplit: boolean) => (
    <AgentTrailView
      embeddedInSplit={embeddedInSplit} workspacePath={workspacePath} workspaceInfo={workspaceInfo}
      activeProjectId={activeProjectId} activeSession={activeSession} messages={messages}
      turnDurationsMs={turnDurationsMs} streamingAssistant={streamingAssistant} isStreaming={isStreaming}
      mode={mode} streamError={streamError} isRightDrawerOpen={ui.rightDrawerTab !== null}
      trailFocusNode={ui.trailFocusNode} pinnedSkills={pinnedSkills} installedSkills={installedSkills}
      fetchProjectMemory={(pid) => projectsApi.getProjectMemory(pid)}
      onCloseRightDrawer={() => ui.setRightDrawerTab(null)} onJumpToDiff={(fp) => void jumpToDiffHunk(fp)}
      footerContent={embeddedInSplit ? undefined : (
        <VStack gap={2} width="100%">
          {pendingInterrupt?.kind === "plan_review" && ui.rightDrawerTab !== "artifacts" && (
            <PlanReviewBanner
              description={pendingInterrupt.summary ?? "구현 계획서를 검토한 뒤 Proceed 또는 취소(Cancel)를 선택해주세요."}
              isBusy={isStreaming} onCancel={() => void resumeInterrupt("deny")} onApprove={() => void resumeInterrupt("approve")}
              startAction={<Button label="Open Plan" variant="secondary" size="sm" onClick={openArtifactsPlan} />}
            />
          )}
          <ShellApprovalCard workspacePath={workspacePath} onResumeInterrupt={(d) => resumeInterrupt(d)} />
          <Composer {...composerProps} />
        </VStack>
      )}
    />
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
                <LayoutHeader hasDivider padding={2}>
                  <HStack hAlign="between" vAlign="center" gap={2} width="100%">
                    <StackItem size="fill">
                      <HStack gap={2} vAlign="center" width="100%">
                        {isCompactShell && <StackItem size="static"><IconButton label="Open projects sidebar" variant="ghost" size="sm" icon={smIcon("menu")} onClick={() => setMobileSidebarOpen(true)} /></StackItem>}
                        <StackItem size="fill">{activeTitle.length > 24 ? <Tooltip content={activeTitle} placement="below" hasHoverIndication={false}>{titleText}</Tooltip> : titleText}</StackItem>
                      </HStack>
                    </StackItem>
                    <StackItem size="static">
                      {isCompactShell ? (
                        <HStack gap={1} vAlign="center">
                          <IconButton label={themeLabel} tooltip={themeLabel} variant="ghost" size="sm" icon={smIcon(ThemeIcon)} onClick={toggleColorMode} />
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
                      ) : (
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
                            <SegmentedControlItem value="split" label="Split" />
                            <SegmentedControlItem value="trail" label="Trail" />
                          </SegmentedControl>
                          <ButtonGroup label="Right inspector panels" size="sm">
                            {(["files", "diff", "artifacts"] as const).map((tab) => (
                              <Button
                                key={tab} label={DRAWER_TITLES[tab]} size="sm" variant={ui.rightDrawerTab === tab ? "primary" : "secondary"}
                                endContent={tab === "diff" && dirtyCount > 0 ? <Badge label={String(dirtyCount)} variant="info" /> : tab === "artifacts" && artifactCount > 0 ? <Badge label={String(artifactCount)} variant="neutral" /> : undefined}
                                onClick={() => toggleDrawer(tab)}
                              />
                            ))}
                          </ButtonGroup>
                        </HStack>
                      )}
                    </StackItem>
                  </HStack>
                </LayoutHeader>
              }
              content={
                <LayoutContent padding={0} isScrollable={false}>
                  {workspaceView === "split" ? (
                    <Layout
                      height="fill" padding={0}
                      start={
                        <>
                          <LayoutPanel resizable={splitResizable} padding={0} isScrollable={false} label="Chat split pane">
                            <VStack width="100%" height="100%" minHeight={0}>{renderMessageStream()}</VStack>
                          </LayoutPanel>
                          <ResizeHandle resizable={splitResizable} direction="horizontal" hasDivider isAlwaysVisible label="Resize chat and trail split" />
                        </>
                      }
                      content={<LayoutContent padding={0} isScrollable={false}><VStack width="100%" height="100%" minHeight={0}>{renderTrail(true)}</VStack></LayoutContent>}
                    />
                  ) : (
                    <VStack width="100%" height="100%" minHeight={0}>{workspaceView === "trail" ? renderTrail(false) : renderMessageStream()}</VStack>
                  )}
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
        isOpen={pendingConfirm !== null} isBusy={isConfirmBusy} title={confirmCopy.title}
        description={confirmCopy.description} actionLabel={confirmCopy.actionLabel}
        onCancel={() => setPendingConfirm(null)} onConfirm={() => void handleConfirmDelete()}
      />
    </AppShell>
  );
}
