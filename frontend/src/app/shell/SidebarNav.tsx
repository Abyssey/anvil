import {
  HStack, IconButton, Layout, LayoutContent, SideNavHeading, SideNavItem, SideNavSection,
  StackItem, StatusDot, Text, Tooltip, VStack, Button, type StatusDotVariant,
} from "@astryxdesign/core";
import {
  BookOpenIcon, Cog6ToothIcon, CpuChipIcon, FolderPlusIcon, MoonIcon, PlusIcon, SparklesIcon, SunIcon, TrashIcon,
} from "@heroicons/react/24/outline";
import { APP_NAME } from "@/shared/constants";
import { renderCompactIcon } from "@/shared/ui";
import type { Project } from "@/features/workspace";
import type { Session, SessionStatus } from "@/features/sessions";

const statusVariant = (s: SessionStatus): StatusDotVariant =>
  s === "awaiting_approval" ? "warning" : s === "running" ? "accent" : s === "error" ? "error" : "neutral";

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
  skillsOpen: boolean;
  mcpOpen: boolean;
  memoryOpen: boolean;
  settingsOpen: boolean;
  enabledSkillsCount: number;
  enabledMcpCount: number;
  isLlmConfigured: boolean;
  modelName: string;
  effectiveDark: boolean;
  onCloseMobileNav: () => void;
  onOpenAddProject: () => void;
  onCreateSession: (projectId: string) => void;
  onSelectSession: (sessionId: string) => void;
  onSelectProject: (projectId: string) => void;
  onRequestDeleteSession: (session: Session) => void;
  onRequestDeleteProject: (project: Project) => void;
  onOpenSkills: () => void;
  onOpenMcp: () => void;
  onOpenMemory: () => void;
  onOpenSettings: () => void;
  onToggleColorMode: () => void;
}

export function SidebarNav(p: SidebarNavProps) {
  const closeNavAnd = (fn: () => void) => () => { p.onCloseMobileNav(); fn(); };
  const themeLabel = p.effectiveDark ? "Switch to light mode" : "Switch to dark mode";
  const dockItems = [
    { label: "Skills", tooltip: p.enabledSkillsCount > 0 ? `Skills (${p.enabledSkillsCount} active)` : "Skills", active: p.skillsOpen, icon: SparklesIcon, onClick: closeNavAnd(p.onOpenSkills) },
    { label: "MCP Servers", tooltip: p.enabledMcpCount > 0 ? `MCP Servers (${p.enabledMcpCount} active)` : "MCP Servers", active: p.mcpOpen, icon: CpuChipIcon, onClick: closeNavAnd(p.onOpenMcp) },
    { label: "Memory", tooltip: "Project Memory", active: p.memoryOpen, icon: BookOpenIcon, onClick: closeNavAnd(p.onOpenMemory) },
    { label: "LLM Settings", tooltip: p.isLlmConfigured ? `LLM Settings (${p.modelName})` : "Configure LLM Settings", active: p.settingsOpen, icon: Cog6ToothIcon, onClick: closeNavAnd(p.onOpenSettings) },
    { label: themeLabel, tooltip: undefined, active: false, icon: p.effectiveDark ? SunIcon : MoonIcon, onClick: p.onToggleColorMode },
  ];

  return (
    <Layout
      height="fill" padding={0}
      header={
        <VStack gap={2} padding={3}>
          <SideNavHeading heading={APP_NAME} />
          <Button label="Add Project" variant="primary" width="100%" icon={renderCompactIcon(FolderPlusIcon)} onClick={closeNavAnd(p.onOpenAddProject)} />
          {p.workspaceError && <Text type="supporting" color="secondary">{p.workspaceError}</Text>}
        </VStack>
      }
      content={
        <LayoutContent padding={2} isScrollable>
          {p.displayProjects.map((project) => {
            const projectSessions = sessionsForProject(p.sessions, project);
            const isCurrent = project.id === p.activeProjectId || project.path === p.workspacePath;
            return (
              <SideNavSection
                key={project.id} title={project.name}
                subtitle={project.is_git_repo ? `git: ${project.branch}` : project.path}
                endContent={
                  <HStack gap={1} vAlign="center">
                    <IconButton label={`New session in ${project.name}`} tooltip="New session" variant="ghost" size="sm" icon={renderCompactIcon(PlusIcon)} onClick={closeNavAnd(() => p.onCreateSession(project.id))} />
                    {p.canDeleteProject && (
                      <IconButton label={`Remove project ${project.name}`} tooltip="Remove project" variant="ghost" size="sm" icon={renderCompactIcon(TrashIcon)} onClick={() => p.onRequestDeleteProject(project)} />
                    )}
                  </HStack>
                }
              >
                {projectSessions.length > 0 ? (
                  projectSessions.map((session) => {
                    const navItem = (
                      <SideNavItem
                        key={session.id} label={session.title} isSelected={session.id === p.activeSessionId}
                        endContent={<StatusDot variant={statusVariant(session.status)} label={session.status} />}
                        actions={
                          <IconButton
                            label={`Delete ${session.title}`} tooltip="Delete session" variant="ghost" size="sm" icon={renderCompactIcon(TrashIcon)}
                            onClick={(e) => { e.stopPropagation(); p.onRequestDeleteSession(session); }}
                          />
                        }
                        onClick={closeNavAnd(() => p.onSelectSession(session.id))}
                      />
                    );
                    return session.title.length > 22
                      ? <Tooltip key={session.id} content={session.title} placement="end" hasHoverIndication={false}>{navItem}</Tooltip>
                      : navItem;
                  })
                ) : (
                  <SideNavItem label={`Open ${project.name}`} isSelected={isCurrent} onClick={closeNavAnd(() => p.onSelectProject(project.id))} />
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
                <IconButton label={item.label} tooltip={item.tooltip} variant={item.active ? "primary" : "secondary"} size="md" width="100%" icon={renderCompactIcon(item.icon)} onClick={item.onClick} />
              </StackItem>
            ))}
          </HStack>
        </VStack>
      }
    />
  );
}
