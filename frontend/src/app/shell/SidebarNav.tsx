import { Fragment, memo, useState } from "react";
import {
  Button,
  Divider,
  HStack,
  IconButton,
  Layout,
  LayoutContent,
  SideNavHeading,
  SideNavItem,
  StackItem,
  Text,
  VStack,
} from "@astryxdesign/core";
import {
  Cog6ToothIcon,
  FolderPlusIcon,
  MagnifyingGlassIcon,
  MoonIcon,
  PlusIcon,
  SunIcon,
} from "@heroicons/react/24/outline";
import { APP_NAME } from "@/shared/constants";
import { renderCompactIcon } from "@/shared/ui";
import type { Project } from "@/features/workspace";
import type { Session, SessionAttentionKind } from "@/features/sessions";
import { SidebarInboxStrip } from "./SidebarInboxStrip";
import { SidebarProjectGroup } from "./SidebarProjectGroup";

export const sessionsForProject = (sessions: Session[], p: Project) =>
  sessions.filter((s) => s.project_id === p.id || (!s.project_id && s.workspace_path === p.path));

export interface SidebarNavProps {
  displayProjects: Project[];
  canDeleteProject: boolean;
  activeProjectId: string | null;
  workspacePath: string;
  workspaceError: string | null;
  sessions: Session[];
  activeSessionId: string | null;
  unreadAttentionBySession?: Readonly<Record<string, SessionAttentionKind>>;
  settingsOpen: boolean;
  effectiveDark: boolean;
  onToggleColorMode: () => void;
  onCloseMobileNav: () => void;
  onOpenCommandPalette: () => void;
  onOpenAddProject: () => void;
  onCreateSession: (projectId: string) => void;
  onSelectSession: (sessionId: string) => void;
  onSelectProject: (projectId: string) => void;
  onRequestRenameProject: (project: Project) => void;
  onTogglePinProject: (project: Project) => void;
  onRequestDeleteProject: (project: Project) => void;
  onRequestRenameSession: (session: Session) => void;
  onTogglePinSession: (session: Session) => void;
  onExportSession?: (session: Session) => void;
  onRequestDeleteSession: (session: Session) => void;
  onOpenSettings: () => void;
}

export const SidebarNav = memo(function SidebarNav(p: SidebarNavProps) {
  const [collapsedById, setCollapsedById] = useState<Record<string, boolean>>({});
  const closeNavAnd = (fn: () => void) => () => {
    p.onCloseMobileNav();
    fn();
  };
  const newSessionTargetId = p.activeProjectId ?? p.displayProjects[0]?.id ?? null;
  const themeLabel = p.effectiveDark ? "Switch to light mode" : "Switch to dark mode";
  const ThemeIcon = p.effectiveDark ? SunIcon : MoonIcon;

  return (
    <Layout
      height="fill"
      padding={0}
      header={
        <VStack gap={2} padding={3}>
          <SideNavHeading
            heading={APP_NAME}
            headerEndContent={
              <IconButton
                label="Search workspace"
                tooltip="Search sessions, files, and code (Ctrl+K)"
                variant="ghost"
                size="sm"
                icon={renderCompactIcon(MagnifyingGlassIcon)}
                onClick={closeNavAnd(p.onOpenCommandPalette)}
              />
            }
          />
          <Button
            label="New Session"
            variant="secondary"
            size="sm"
            width="100%"
            icon={renderCompactIcon(PlusIcon)}
            isDisabled={!newSessionTargetId}
            onClick={closeNavAnd(() => {
              if (newSessionTargetId) p.onCreateSession(newSessionTargetId);
            })}
          />
          {p.workspaceError && (
            <Text type="supporting" color="secondary">
              {p.workspaceError}
            </Text>
          )}
        </VStack>
      }
      content={
        <LayoutContent padding={2} isScrollable>
          <VStack gap={1.5} width="100%">
            <SidebarInboxStrip
              sessions={p.sessions}
              projects={p.displayProjects}
              activeSessionId={p.activeSessionId}
              unreadAttentionBySession={p.unreadAttentionBySession ?? {}}
              onSelectSession={(sid) => closeNavAnd(() => p.onSelectSession(sid))()}
            />
            <HStack hAlign="between" vAlign="center" paddingInline={1} width="100%">
              <Text type="supporting" weight="semibold" color="secondary">
                Projects
              </Text>
              <IconButton
                label="Add Project"
                tooltip="Add project folder"
                variant="ghost"
                size="sm"
                icon={renderCompactIcon(FolderPlusIcon)}
                onClick={closeNavAnd(p.onOpenAddProject)}
              />
            </HStack>

            {p.displayProjects.map((project, idx) => {
              const projectSessions = sessionsForProject(p.sessions, project);
              const isCurrent =
                project.id === p.activeProjectId || project.path === p.workspacePath;
              return (
                <Fragment key={project.id}>
                  {idx > 0 && <Divider />}
                  <SidebarProjectGroup
                    project={project}
                    sessions={projectSessions}
                    activeSessionId={p.activeSessionId}
                    isCurrentProject={isCurrent}
                    isCollapsed={Boolean(collapsedById[project.id])}
                    canDeleteProject={p.canDeleteProject}
                    onToggleCollapse={() =>
                      setCollapsedById((prev) => ({ ...prev, [project.id]: !prev[project.id] }))
                    }
                    onSelectProject={closeNavAnd(() => p.onSelectProject(project.id))}
                    onCreateSession={(pid) => closeNavAnd(() => p.onCreateSession(pid))()}
                    onSelectSession={(sid) => closeNavAnd(() => p.onSelectSession(sid))()}
                    onRequestRenameProject={p.onRequestRenameProject}
                    onTogglePinProject={p.onTogglePinProject}
                    onRequestDeleteProject={p.onRequestDeleteProject}
                    onRequestRenameSession={p.onRequestRenameSession}
                    onTogglePinSession={p.onTogglePinSession}
                    onExportSession={p.onExportSession}
                    onRequestDeleteSession={p.onRequestDeleteSession}
                  />
                </Fragment>
              );
            })}
          </VStack>
        </LayoutContent>
      }
      footer={
        <VStack gap={0} padding={0} width="100%">
          <Divider />
          <HStack gap={1} vAlign="center" padding={2} width="100%">
            <StackItem size="fill">
              <SideNavItem
                size="sm"
                label="Settings"
                icon={renderCompactIcon(Cog6ToothIcon)}
                isSelected={p.settingsOpen}
                onClick={closeNavAnd(p.onOpenSettings)}
              />
            </StackItem>
            <StackItem size="static">
              <IconButton
                label={themeLabel}
                tooltip={themeLabel}
                variant="ghost"
                size="sm"
                icon={renderCompactIcon(ThemeIcon)}
                onClick={p.onToggleColorMode}
              />
            </StackItem>
          </HStack>
        </VStack>
      }
    />
  );
});
