import { useEffect, useState } from "react";
import {
  AppShell, Badge, Button, ButtonGroup, Drawer, HStack, IconButton, Layout, LayoutContent,
  LayoutHeader, LayoutPanel, MoreMenu, ResizeHandle, SegmentedControl, SegmentedControlItem,
  SideNavHeading, SideNavItem, SideNavSection, StackItem, StatusDot, Text, Toolbar, Tooltip,
  useResizable, VStack, type StatusDotVariant,
} from "@astryxdesign/core";
import {
  BookOpenIcon, Cog6ToothIcon, FolderPlusIcon, MoonIcon,
  PlusIcon, SparklesIcon, SunIcon, TrashIcon, XMarkIcon,
} from "@heroicons/react/24/outline";
import type { Project, Session, SessionStatus } from "../../api/types";
import { APP_NAME } from "../../constants";
import { useColorMode } from "../../state/colorMode";
import { useWorkspace, type RightDrawerTab, type WorkspaceView } from "../../state/workspaceContext";
import { summarizeToolTarget } from "../../utils/sessionTrace";
import { ArtifactDrawer } from "../artifacts/ArtifactDrawer";
import { MessageStream } from "../chat/MessageStream";
import { DiffDrawer } from "../diff/DiffDrawer";
import { FileExplorerDrawer } from "../explorer/FileExplorerDrawer";
import { AgentTrailView } from "../trace/AgentTrailView";
import { ConfirmAlert, smIcon, useMediaQuery } from "./AppErrorBoundary";

type DrawerKey = Exclude<RightDrawerTab, null>;
type PendingConfirm = { kind: "session"; session: Session } | { kind: "project"; project: Project };
const DRAWER_TITLES: Record<DrawerKey, string> = { files: "Files", diff: "Diff", artifacts: "Artifacts" };
const statusVariant = (s: SessionStatus): StatusDotVariant =>
  s === "awaiting_approval" ? "warning" : s === "running" ? "accent" : s === "error" ? "error" : "neutral";
const sessionsForProject = (sessions: Session[], p: Project) =>
  sessions.filter((s) => s.project_id === p.id || (!s.project_id && s.workspace_path === p.path));

export function WorkspaceShell() {
  const { state, actions, meta } = useWorkspace();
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
      if (pendingConfirm.kind === "session") await actions.removeSession(pendingConfirm.session.id);
      else await actions.removeProject(pendingConfirm.project.id);
    } catch { /* Surfaced via workspace state */ }
    finally { setPendingConfirm(null); setIsConfirmBusy(false); }
  };
  const sidebarResizable = useResizable({ defaultSize: 280, minSize: 220, maxSize: 520, autoSaveId: "layout.sidebar.width" });
  const splitResizable = useResizable({ defaultSize: 540, minSize: 360, maxSize: 940, autoSaveId: "layout.split.chat_width" });
  const drawerResizable = useResizable({ defaultSize: 460, minSize: 340, maxSize: 720, autoSaveId: "layout.drawer.width" });
  const dirtyCount = state.diff?.files.length ?? 0;
  const artifactCount = state.artifacts.artifacts.length;
  const toggleDrawer = (tab: DrawerKey) => actions.openRightDrawer(state.rightDrawerTab === tab ? null : tab);
  const displayProjects: Project[] = state.projects.length > 0 ? state.projects : state.workspacePath ? [{
    id: state.activeProjectId ?? "default",
    name: state.workspaceInfo?.name ?? state.workspacePath.split("/").pop() ?? "Workspace",
    path: state.workspacePath, is_git_repo: state.workspaceInfo?.is_git_repo ?? false,
    branch: state.workspaceInfo?.branch ?? "", created_at: "", updated_at: "",
  }] : [];
  const themeLabel = effectiveDark ? "Switch to light mode" : "Switch to dark mode";
  const ThemeIcon = effectiveDark ? SunIcon : MoonIcon;
  const closeNavAnd = (fn: () => void) => () => { setMobileSidebarOpen(false); fn(); };
  const skillsTip = state.pinnedSkills.length > 0 ? `Skills (${state.pinnedSkills.length} pinned)` : "Skills";
  const settingsTip = meta.configured ? `LLM Settings (${state.settings.model})` : "Configure LLM Settings";
  const dockItems = [
    { label: "Skills", tooltip: skillsTip, active: state.skillsOpen, icon: SparklesIcon, onClick: closeNavAnd(actions.openSkills) },
    { label: "Memory", tooltip: "Project Memory", active: state.memoryOpen, icon: BookOpenIcon, onClick: closeNavAnd(actions.openMemory) },
    { label: "LLM Settings", tooltip: settingsTip, active: state.settingsOpen, icon: Cog6ToothIcon, onClick: closeNavAnd(actions.openSettings) },
    { label: themeLabel, tooltip: undefined, active: false, icon: ThemeIcon, onClick: toggleColorMode },
  ];

  const liveActivityLabel = (() => {
    const pending = state.activeSession?.pending_interrupt;
    if (pending) {
      return pending.kind === "user_question" ? "질문 응답 대기"
        : pending.kind === "plan_review" ? "계획 승인 대기"
        : "명령 승인 대기";
    }
    if (!state.isStreaming || !state.streamingAssistant) return null;
    const running = [...state.streamingAssistant.toolCalls].reverse().find((t) => t.status === "running");
    if (running) {
      const target = summarizeToolTarget(running, state.workspacePath).slice(0, 28);
      return `${running.name}: ${target}`;
    }
    return state.streamingAssistant.content.trim().length > 0 ? "답변 생성 중" : "모델 추론 중";
  })();

  const sidebarInnerLayout = (
    <Layout
      height="fill" padding={0}
      header={
        <VStack gap={2} padding={3}>
          <SideNavHeading heading={APP_NAME} />
          <Button label="Add Project" variant="primary" width="100%" icon={smIcon(FolderPlusIcon)} onClick={closeNavAnd(actions.openAddProject)} />
          {state.workspaceError && <Text type="supporting" color="secondary">{state.workspaceError}</Text>}
        </VStack>
      }
      content={
        <LayoutContent padding={2} isScrollable>
          {displayProjects.map((project) => {
            const projectSessions = sessionsForProject(state.sessions, project);
            const isCurrent = project.id === state.activeProjectId || project.path === state.workspacePath;
            return (
              <SideNavSection
                key={project.id} title={project.name}
                subtitle={project.is_git_repo ? `git: ${project.branch}` : project.path}
                endContent={
                  <HStack gap={1} vAlign="center">
                    <IconButton label={`New session in ${project.name}`} tooltip="New session" variant="ghost"
                      size="sm" icon={smIcon(PlusIcon)}
                      onClick={closeNavAnd(() => void actions.createNewSession(project.id))} />
                    {state.projects.length > 1 && (
                      <IconButton label={`Remove project ${project.name}`} tooltip="Remove project" variant="ghost"
                        size="sm" icon={smIcon(TrashIcon)}
                        onClick={() => setPendingConfirm({ kind: "project", project })} />
                    )}
                  </HStack>
                }
              >
                {projectSessions.length > 0 ? (
                  projectSessions.map((session) => {
                    const navItem = (
                      <SideNavItem
                        key={session.id} label={session.title}
                        isSelected={session.id === state.activeSession?.id}
                        endContent={<StatusDot variant={statusVariant(session.status)} label={session.status} />}
                        actions={
                          <IconButton label={`Delete ${session.title}`} tooltip="Delete session" variant="ghost"
                            size="sm" icon={smIcon(TrashIcon)}
                            onClick={(e) => { e.stopPropagation(); setPendingConfirm({ kind: "session", session }); }}
                          />
                        }
                        onClick={closeNavAnd(() => void actions.selectSession(session.id))}
                      />
                    );
                    return session.title.length > 22
                      ? <Tooltip key={session.id} content={session.title} placement="end" hasHoverIndication={false}>{navItem}</Tooltip>
                      : navItem;
                  })
                ) : (
                  <SideNavItem label={`Open ${project.name}`} isSelected={isCurrent} onClick={closeNavAnd(() => void actions.selectProject(project.id))} />
                )}
              </SideNavSection>
            );
          })}
        </LayoutContent>
      }
      footer={
        <VStack padding={2}>
          <HStack gap={1.5} vAlign="center" width="100%">
            {dockItems.map((item) => (
              <StackItem key={item.label} size="fill">
                <IconButton label={item.label} tooltip={item.tooltip} variant={item.active ? "primary" : "secondary"}
                  size="md" width="100%" icon={smIcon(item.icon)} onClick={item.onClick} />
              </StackItem>
            ))}
          </HStack>
        </VStack>
      }
    />
  );

  const rawView: WorkspaceView = state.workspaceView ?? "chat";
  const workspaceView: WorkspaceView = isCompactShell && rawView === "split" ? "chat" : rawView;
  const activeTitle = state.activeSession?.title ?? "New Session";
  const titleText = <Text type="label" weight="semibold" maxLines={1}>{activeTitle}</Text>;
  const inspectorInner = (
    <>
      <Toolbar
        label="Drawer header" dividers={["bottom"]}
        startContent={<Text type="label" weight="semibold">{DRAWER_TITLES[state.rightDrawerTab ?? "diff"]}</Text>}
        endContent={
          <IconButton label="Close drawer" variant="ghost" size="sm" icon={smIcon(XMarkIcon)} onClick={() => actions.openRightDrawer(null)} />
        }
      />
      {state.rightDrawerTab === "artifacts" && <ArtifactDrawer />}
      {state.rightDrawerTab === "files" && <FileExplorerDrawer />}
      {state.rightDrawerTab === "diff" && <DiffDrawer />}
    </>
  );

  const confirmCopy = (() => {
    if (!pendingConfirm) return { title: "", description: "", actionLabel: "Delete" };
    if (pendingConfirm.kind === "session") {
      const s = pendingConfirm.session;
      const running = s.status === "running" || (state.activeSession?.id === s.id && state.isStreaming);
      const base = "permanently remove its conversation history, artifacts, and turn snapshots.";
      return {
        title: `Delete session "${s.title}"?`,
        description: running
          ? `This session is currently running. Deleting it will stop the active run and ${base}`
          : "This permanently deletes the conversation history, artifacts, and turn snapshots for this session.",
        actionLabel: "Delete Session",
      };
    }
    const p = pendingConfirm.project;
    const n = sessionsForProject(state.sessions, p).length;
    return {
      title: `Remove project "${p.name}"?`,
      description: `This removes "${p.name}" along with ${n} ${n === 1 ? "session" : "sessions"} ` +
        `and its project memory. Local files on disk (${p.path}) will not be deleted.`,
      actionLabel: "Remove Project",
    };
  })();

  return (
    <AppShell height="fill">
      <Layout
        height="fill" padding={0}
        start={isCompactShell ? undefined : (
          <>
            <LayoutPanel resizable={sidebarResizable} padding={0} isScrollable={false} role="navigation" label="Side navigation">
              {sidebarInnerLayout}
            </LayoutPanel>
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
                        {isCompactShell && (
                          <StackItem size="static">
                            <IconButton label="Open projects sidebar" variant="ghost" size="sm" icon={smIcon("menu")} onClick={() => setMobileSidebarOpen(true)} />
                          </StackItem>
                        )}
                        <StackItem size="fill">
                          {activeTitle.length > 24
                            ? <Tooltip content={activeTitle} placement="below" hasHoverIndication={false}>{titleText}</Tooltip>
                            : titleText}
                        </StackItem>
                      </HStack>
                    </StackItem>
                    <StackItem size="static">
                      {isCompactShell ? (
                        <HStack gap={1} vAlign="center">
                          <IconButton label={themeLabel} tooltip={themeLabel} variant="ghost" size="sm" icon={smIcon(ThemeIcon)} onClick={toggleColorMode} />
                          <MoreMenu
                            label="Workspace tools" alignment="end" size="sm"
                            items={[
                              { label: workspaceView === "trail" ? "Chat" : "Trail", onClick: () => actions.setWorkspaceView?.(workspaceView === "trail" ? "chat" : "trail") },
                              { label: "Skills", onClick: actions.openSkills },
                              { label: "Memory", onClick: actions.openMemory },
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
                              label={liveActivityLabel}
                              tooltip="클릭하여 Trail에서 현재 실행 단계 보기"
                              variant="secondary"
                              size="sm"
                              icon={<StatusDot variant={state.isStreaming ? "accent" : "warning"} label="Active step" isPulsing={state.isStreaming} />}
                              onClick={() => actions.focusTrailNode?.("")}
                            />
                          )}
                          <SegmentedControl label="Workspace view" size="sm" value={workspaceView} onChange={(val) => actions.setWorkspaceView?.(val as WorkspaceView)}>
                            <SegmentedControlItem value="chat" label="Chat" />
                            <SegmentedControlItem value="split" label="Split" />
                            <SegmentedControlItem value="trail" label="Trail" />
                          </SegmentedControl>
                          <ButtonGroup label="Right inspector panels" size="sm">
                            {(["files", "diff", "artifacts"] as const).map((tab) => (
                              <Button
                                key={tab} label={DRAWER_TITLES[tab]} size="sm"
                                variant={state.rightDrawerTab === tab ? "primary" : "secondary"}
                                endContent={
                                  tab === "diff" && dirtyCount > 0 ? <Badge label={String(dirtyCount)} variant="info" />
                                  : tab === "artifacts" && artifactCount > 0 ? <Badge label={String(artifactCount)} variant="neutral" />
                                  : undefined
                                }
                                onClick={() => toggleDrawer(tab)} />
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
                            <VStack width="100%" height="100%" minHeight={0}><MessageStream /></VStack>
                          </LayoutPanel>
                          <ResizeHandle resizable={splitResizable} direction="horizontal" hasDivider isAlwaysVisible label="Resize chat and trail split" />
                        </>
                      }
                      content={
                        <LayoutContent padding={0} isScrollable={false}>
                          <VStack width="100%" height="100%" minHeight={0}><AgentTrailView embeddedInSplit /></VStack>
                        </LayoutContent>
                      }
                    />
                  ) : (
                    <VStack width="100%" height="100%" minHeight={0}>
                      {workspaceView === "trail" ? <AgentTrailView /> : <MessageStream />}
                    </VStack>
                  )}
                </LayoutContent>
              }
              end={!isCompactShell && state.rightDrawerTab ? (
                <>
                  <ResizeHandle resizable={drawerResizable} isReversed hasDivider isAlwaysVisible label="Resize right panel" />
                  <LayoutPanel resizable={drawerResizable} padding={0} isScrollable label="Inspector drawer">{inspectorInner}</LayoutPanel>
                </>
              ) : undefined}
            />
          </LayoutContent>
        }
      />
      {isCompactShell && (
        <>
          <Drawer isOpen={mobileSidebarOpen} onOpenChange={setMobileSidebarOpen} side="start" width={280} padding={0} label="Side navigation">
            {sidebarInnerLayout}
          </Drawer>
          <Drawer isOpen={Boolean(state.rightDrawerTab)}
            onOpenChange={(open) => { if (!open) actions.openRightDrawer(null); }} side="end" width={400} padding={0}
            label="Inspector drawer">
            {inspectorInner}
          </Drawer>
        </>
      )}
      <ConfirmAlert isOpen={pendingConfirm !== null} isBusy={isConfirmBusy} title={confirmCopy.title}
        description={confirmCopy.description} actionLabel={confirmCopy.actionLabel}
        onCancel={() => setPendingConfirm(null)} onConfirm={() => void handleConfirmDelete()} />
    </AppShell>
  );
}
