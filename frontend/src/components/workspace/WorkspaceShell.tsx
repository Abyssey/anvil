import { useEffect, useState } from "react";
import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { AppShell } from "@astryxdesign/core/AppShell";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { ButtonGroup } from "@astryxdesign/core/ButtonGroup";
import { Drawer } from "@astryxdesign/core/Drawer";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import {
  Layout,
  LayoutContent,
  LayoutHeader,
  LayoutPanel,
} from "@astryxdesign/core/Layout";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { ResizeHandle, useResizable } from "@astryxdesign/core/Resizable";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import {
  SideNavHeading,
  SideNavItem,
  SideNavSection,
} from "@astryxdesign/core/SideNav";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Stack";
import { StatusDot, type StatusDotVariant } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { Toolbar } from "@astryxdesign/core/Toolbar";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import {
  BookOpenIcon,
  Cog6ToothIcon,
  FolderPlusIcon,
  MoonIcon,
  PlusIcon,
  SparklesIcon,
  SunIcon,
  TrashIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import type { Project, Session, SessionStatus } from "../../api/types";
import { APP_NAME } from "../../constants";
import { useColorMode } from "../../state/colorMode";
import {
  useWorkspace,
  type RightDrawerTab,
  type WorkspaceView,
} from "../../state/workspaceContext";
import { ArtifactDrawer } from "../artifacts/ArtifactDrawer";
import { MessageStream } from "../chat/MessageStream";
import { DiffDrawer } from "../diff/DiffDrawer";
import { FileExplorerDrawer } from "../explorer/FileExplorerDrawer";
import { AgentTrailView } from "../trace/AgentTrailView";

function statusVariant(status: SessionStatus): StatusDotVariant {
  if (status === "awaiting_approval") return "warning";
  if (status === "running") return "accent";
  if (status === "error") return "error";
  return "neutral";
}

function sessionsForProject(sessions: Session[], project: Project): Session[] {
  return sessions.filter(
    (s) => s.project_id === project.id || (!s.project_id && s.workspace_path === project.path),
  );
}

function readCompactShell(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(max-width: 767px)").matches;
}

export function WorkspaceShell() {
  const { state, actions, meta } = useWorkspace();
  const { effectiveDark, toggleColorMode } = useColorMode();
  const [isCompactShell, setIsCompactShell] = useState<boolean>(readCompactShell);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [pendingDeleteSession, setPendingDeleteSession] = useState<Session | null>(null);
  const [isDeletingSession, setIsDeletingSession] = useState(false);
  const [pendingDeleteProject, setPendingDeleteProject] = useState<Project | null>(null);
  const [isDeletingProject, setIsDeletingProject] = useState(false);

  const handleConfirmDeleteSession = async () => {
    if (!pendingDeleteSession || isDeletingSession) return;
    setIsDeletingSession(true);
    try {
      await actions.removeSession(pendingDeleteSession.id);
      setPendingDeleteSession(null);
    } catch {
      setPendingDeleteSession(null);
    } finally {
      setIsDeletingSession(false);
    }
  };

  const handleConfirmDeleteProject = async () => {
    if (!pendingDeleteProject || isDeletingProject) return;
    setIsDeletingProject(true);
    try {
      await actions.removeProject(pendingDeleteProject.id);
      setPendingDeleteProject(null);
    } catch {
      setPendingDeleteProject(null);
    } finally {
      setIsDeletingProject(false);
    }
  };

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mql = window.matchMedia("(max-width: 767px)");
    const onChange = (e: MediaQueryListEvent) => {
      setIsCompactShell(e.matches);
      if (!e.matches) {
        setMobileSidebarOpen(false);
      }
    };
    setIsCompactShell(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  const sidebarResizable = useResizable({
    defaultSize: 280,
    minSize: 220,
    maxSize: 520,
    autoSaveId: "layout.sidebar.width",
  });
  const drawerResizable = useResizable({
    defaultSize: 460,
    minSize: 340,
    maxSize: 720,
    autoSaveId: "layout.drawer.width",
  });

  const dirtyCount = state.diff?.files.length ?? 0;

  const toggleDrawer = (tab: Exclude<RightDrawerTab, null>) => {
    actions.openRightDrawer(state.rightDrawerTab === tab ? null : tab);
  };

  const displayProjects: Project[] =
    state.projects.length > 0
      ? state.projects
      : state.workspacePath
        ? [
            {
              id: state.activeProjectId ?? "default",
              name: state.workspaceInfo?.name ?? state.workspacePath.split("/").pop() ?? "Workspace",
              path: state.workspacePath,
              is_git_repo: state.workspaceInfo?.is_git_repo ?? false,
              branch: state.workspaceInfo?.branch ?? "",
              created_at: "",
              updated_at: "",
            },
          ]
        : [];

  const colorModeButton = (
    <IconButton
      label={effectiveDark ? "Switch to light mode" : "Switch to dark mode"}
      tooltip={effectiveDark ? "Switch to light mode" : "Switch to dark mode"}
      variant="ghost"
      size="sm"
      icon={<Icon icon={effectiveDark ? SunIcon : MoonIcon} size="sm" />}
      onClick={toggleColorMode}
    />
  );

  const sidebarInnerLayout = (
    <Layout
      height="fill"
      padding={0}
      header={
        <VStack gap={2} padding={3}>
          <SideNavHeading heading={APP_NAME} />
          <Button
            label="Add Project"
            variant="primary"
            width="100%"
            icon={<Icon icon={FolderPlusIcon} size="sm" />}
            onClick={() => {
              setMobileSidebarOpen(false);
              actions.openAddProject();
            }}
          />
          {state.workspaceError && (
            <Text type="supporting" color="secondary">
              {state.workspaceError}
            </Text>
          )}
        </VStack>
      }
      content={
        <LayoutContent padding={2} isScrollable>
          {displayProjects.map((project) => {
            const projectSessions = sessionsForProject(state.sessions, project);
            const isCurrentProject =
              project.id === state.activeProjectId || project.path === state.workspacePath;
            return (
              <SideNavSection
                key={project.id}
                title={project.name}
                subtitle={project.is_git_repo ? `git: ${project.branch}` : project.path}
                endContent={
                  <HStack gap={1} vAlign="center">
                    <IconButton
                      label={`New session in ${project.name}`}
                      tooltip="New session"
                      variant="ghost"
                      size="sm"
                      icon={<Icon icon={PlusIcon} size="sm" />}
                      onClick={() => {
                        setMobileSidebarOpen(false);
                        void actions.createNewSession(project.id);
                      }}
                    />
                    {state.projects.length > 1 && (
                      <IconButton
                        label={`Remove project ${project.name}`}
                        tooltip="Remove project"
                        variant="ghost"
                        size="sm"
                        icon={<Icon icon={TrashIcon} size="sm" />}
                        onClick={() => setPendingDeleteProject(project)}
                      />
                    )}
                  </HStack>
                }
              >
                {projectSessions.length > 0 ? (
                  projectSessions.map((session) => {
                    const needsTooltip = session.title.length > 22;
                    const navItem = (
                      <SideNavItem
                        key={session.id}
                        label={session.title}
                        isSelected={session.id === state.activeSession?.id}
                        endContent={
                          <StatusDot
                            variant={statusVariant(session.status)}
                            label={session.status}
                          />
                        }
                        actions={
                          <IconButton
                            label={`Delete ${session.title}`}
                            tooltip="Delete session"
                            variant="ghost"
                            size="sm"
                            icon={<Icon icon={TrashIcon} size="sm" />}
                            onClick={(e) => {
                              e.stopPropagation();
                              setPendingDeleteSession(session);
                            }}
                          />
                        }
                        onClick={() => {
                          setMobileSidebarOpen(false);
                          void actions.selectSession(session.id);
                        }}
                      />
                    );
                    return needsTooltip ? (
                      <Tooltip
                        key={session.id}
                        content={session.title}
                        placement="end"
                        hasHoverIndication={false}
                      >
                        {navItem}
                      </Tooltip>
                    ) : (
                      navItem
                    );
                  })
                ) : (
                  <SideNavItem
                    label={`Open ${project.name}`}
                    isSelected={isCurrentProject}
                    onClick={() => {
                      setMobileSidebarOpen(false);
                      void actions.selectProject(project.id);
                    }}
                  />
                )}
              </SideNavSection>
            );
          })}
        </LayoutContent>
      }
      footer={
        <VStack padding={2}>
          <HStack gap={1.5} vAlign="center" width="100%">
            <StackItem size="fill">
              <IconButton
                label="Skills"
                tooltip={
                  state.pinnedSkills.length > 0
                    ? `Skills (${state.pinnedSkills.length} pinned)`
                    : "Skills"
                }
                variant={state.skillsOpen ? "primary" : "secondary"}
                size="md"
                width="100%"
                icon={<Icon icon={SparklesIcon} size="sm" />}
                onClick={() => {
                  setMobileSidebarOpen(false);
                  actions.openSkills();
                }}
              />
            </StackItem>
            <StackItem size="fill">
              <IconButton
                label="Memory"
                tooltip="Project Memory"
                variant={state.memoryOpen ? "primary" : "secondary"}
                size="md"
                width="100%"
                icon={<Icon icon={BookOpenIcon} size="sm" />}
                onClick={() => {
                  setMobileSidebarOpen(false);
                  actions.openMemory();
                }}
              />
            </StackItem>
            <StackItem size="fill">
              <IconButton
                label="LLM Settings"
                tooltip={
                  meta.configured
                    ? `LLM Settings (${state.settings.model})`
                    : "Configure LLM Settings"
                }
                variant={state.settingsOpen ? "primary" : "secondary"}
                size="md"
                width="100%"
                icon={<Icon icon={Cog6ToothIcon} size="sm" />}
                onClick={() => {
                  setMobileSidebarOpen(false);
                  actions.openSettings();
                }}
              />
            </StackItem>
            <StackItem size="fill">
              <IconButton
                label={effectiveDark ? "Switch to light mode" : "Switch to dark mode"}
                variant="secondary"
                size="md"
                width="100%"
                icon={<Icon icon={effectiveDark ? SunIcon : MoonIcon} size="sm" />}
                onClick={toggleColorMode}
              />
            </StackItem>
          </HStack>
        </VStack>
      }
    />
  );

  const sidebarPanel = (
    <>
      <LayoutPanel
        resizable={sidebarResizable}
        padding={0}
        isScrollable={false}
        role="navigation"
        label="Side navigation"
      >
        {sidebarInnerLayout}
      </LayoutPanel>
      <ResizeHandle
        resizable={sidebarResizable}
        direction="horizontal"
        hasDivider
        isAlwaysVisible
        label="Resize projects sidebar"
      />
    </>
  );

  const workspaceView: WorkspaceView = state.workspaceView ?? "chat";
  const activeTitle = state.activeSession?.title ?? "New Session";

  const drawerContent =
    state.rightDrawerTab === "artifacts" ? (
      <ArtifactDrawer />
    ) : state.rightDrawerTab === "files" ? (
      <FileExplorerDrawer />
    ) : state.rightDrawerTab === "diff" ? (
      <DiffDrawer />
    ) : null;

  const inspectorInner = (
    <>
      <Toolbar
        label="Drawer header"
        dividers={["bottom"]}
        startContent={
          <Text type="label" weight="semibold">
            {state.rightDrawerTab === "artifacts"
              ? "Artifacts"
              : state.rightDrawerTab === "files"
                ? "Files"
                : "Diff"}
          </Text>
        }
        endContent={
          <IconButton
            label="Close drawer"
            variant="ghost"
            size="sm"
            icon={<Icon icon={XMarkIcon} size="sm" />}
            onClick={() => actions.openRightDrawer(null)}
          />
        }
      />
      {drawerContent}
    </>
  );

  return (
    <AppShell height="fill">
      <Layout
        height="fill"
        padding={0}
        start={isCompactShell ? undefined : sidebarPanel}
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
                            <IconButton
                              label="Open projects sidebar"
                              variant="ghost"
                              size="sm"
                              icon={<Icon icon="menu" size="sm" />}
                              onClick={() => setMobileSidebarOpen(true)}
                            />
                          </StackItem>
                        )}
                        <StackItem size="fill">
                          {activeTitle.length > 24 ? (
                            <Tooltip
                              content={activeTitle}
                              placement="below"
                              hasHoverIndication={false}
                            >
                              <Text type="label" weight="semibold" maxLines={1}>
                                {activeTitle}
                              </Text>
                            </Tooltip>
                          ) : (
                            <Text type="label" weight="semibold" maxLines={1}>
                              {activeTitle}
                            </Text>
                          )}
                        </StackItem>
                      </HStack>
                    </StackItem>

                    <StackItem size="static">
                      {isCompactShell ? (
                        <HStack gap={1} vAlign="center">
                          {colorModeButton}
                          <MoreMenu
                            label="Workspace tools"
                            alignment="end"
                            size="sm"
                            items={[
                              {
                                label: workspaceView === "trail" ? "Chat" : "Trail",
                                onClick: () =>
                                  actions.setWorkspaceView?.(
                                    workspaceView === "trail" ? "chat" : "trail",
                                  ),
                              },
                              { label: "Skills", onClick: actions.openSkills },
                              { label: "Memory", onClick: actions.openMemory },
                              { label: "Artifacts", onClick: () => toggleDrawer("artifacts") },
                              { label: "Files", onClick: () => toggleDrawer("files") },
                              {
                                label: dirtyCount > 0 ? `Diff (${dirtyCount})` : "Diff",
                                onClick: () => toggleDrawer("diff"),
                              },
                            ]}
                          />
                        </HStack>
                      ) : (
                        <HStack gap={2} vAlign="center">
                          <SegmentedControl
                            label="Workspace view"
                            size="sm"
                            value={workspaceView}
                            onChange={(val) => actions.setWorkspaceView?.(val as WorkspaceView)}
                          >
                            <SegmentedControlItem value="chat" label="Chat" />
                            <SegmentedControlItem value="trail" label="Trail" />
                          </SegmentedControl>
                          <ButtonGroup label="Right inspector panels" size="sm">
                            <Button
                              label="Files"
                              variant={state.rightDrawerTab === "files" ? "primary" : "secondary"}
                              size="sm"
                              onClick={() => toggleDrawer("files")}
                            />
                            <Button
                              label="Diff"
                              variant={state.rightDrawerTab === "diff" ? "primary" : "secondary"}
                              size="sm"
                              endContent={
                                dirtyCount > 0 ? (
                                  <Badge label={String(dirtyCount)} variant="info" />
                                ) : undefined
                              }
                              onClick={() => toggleDrawer("diff")}
                            />
                            <Button
                              label="Artifacts"
                              variant={
                                state.rightDrawerTab === "artifacts" ? "primary" : "secondary"
                              }
                              size="sm"
                              onClick={() => toggleDrawer("artifacts")}
                            />
                          </ButtonGroup>
                        </HStack>
                      )}
                    </StackItem>
                  </HStack>
                </LayoutHeader>
              }
              content={
                <LayoutContent padding={0} isScrollable={false}>
                  <VStack height="100%" minHeight={0}>
                    {workspaceView === "trail" ? <AgentTrailView /> : <MessageStream />}
                  </VStack>
                </LayoutContent>
              }
              end={
                !isCompactShell && state.rightDrawerTab ? (
                  <>
                    <ResizeHandle
                      resizable={drawerResizable}
                      isReversed
                      hasDivider
                      isAlwaysVisible
                      label="Resize right panel"
                    />
                    <LayoutPanel
                      resizable={drawerResizable}
                      padding={0}
                      isScrollable
                      label="Inspector drawer"
                    >
                      {inspectorInner}
                    </LayoutPanel>
                  </>
                ) : undefined
              }
            />
          </LayoutContent>
        }
      />

      {isCompactShell && (
        <>
          <Drawer
            isOpen={mobileSidebarOpen}
            onOpenChange={setMobileSidebarOpen}
            side="start"
            width={280}
            padding={0}
            label="Side navigation"
          >
            {sidebarInnerLayout}
          </Drawer>
          <Drawer
            isOpen={Boolean(state.rightDrawerTab)}
            onOpenChange={(open) => {
              if (!open) actions.openRightDrawer(null);
            }}
            side="end"
            width={400}
            padding={0}
            label="Inspector drawer"
          >
            {inspectorInner}
          </Drawer>
        </>
      )}

      <AlertDialog
        isOpen={pendingDeleteSession !== null}
        onOpenChange={(open) => {
          if (!open && !isDeletingSession) {
            setPendingDeleteSession(null);
          }
        }}
        title={`Delete session "${pendingDeleteSession?.title ?? ""}"?`}
        description={
          pendingDeleteSession &&
          (pendingDeleteSession.status === "running" ||
            (state.activeSession?.id === pendingDeleteSession.id && state.isStreaming))
            ? "This session is currently running. Deleting it will stop the active run and permanently remove its conversation history, artifacts, and turn snapshots."
            : "This permanently deletes the conversation history, artifacts, and turn snapshots for this session."
        }
        cancelLabel="Cancel"
        actionLabel="Delete Session"
        actionVariant="destructive"
        isActionLoading={isDeletingSession}
        onAction={() => void handleConfirmDeleteSession()}
      />

      <AlertDialog
        isOpen={pendingDeleteProject !== null}
        onOpenChange={(open) => {
          if (!open && !isDeletingProject) {
            setPendingDeleteProject(null);
          }
        }}
        title={`Remove project "${pendingDeleteProject?.name ?? ""}"?`}
        description={
          pendingDeleteProject
            ? (() => {
                const count = sessionsForProject(state.sessions, pendingDeleteProject).length;
                return `This removes "${pendingDeleteProject.name}" along with ${count} ${count === 1 ? "session" : "sessions"} and its project memory. Local files on disk (${pendingDeleteProject.path}) will not be deleted.`;
              })()
            : ""
        }
        cancelLabel="Cancel"
        actionLabel="Remove Project"
        actionVariant="destructive"
        isActionLoading={isDeletingProject}
        onAction={() => void handleConfirmDeleteProject()}
      />
    </AppShell>
  );
}
