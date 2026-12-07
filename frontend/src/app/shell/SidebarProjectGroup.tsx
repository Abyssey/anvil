import {
  Badge,
  ContextMenu,
  type ContextMenuOption,
  HStack,
  Icon,
  IconButton,
  SideNavItem,
  StatusDot,
  Text,
  Tooltip,
  VStack,
  type StatusDotVariant,
} from "@astryxdesign/core";
import {
  BookmarkIcon,
  BookmarkSlashIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  FolderOpenIcon,
  PlusIcon,
  PencilSquareIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
import { renderCompactIcon } from "@/shared/ui";
import type { Project } from "@/features/workspace";
import type { Session, SessionStatus } from "@/features/sessions";

const statusVariant = (s: SessionStatus): StatusDotVariant =>
  s === "awaiting_approval" ? "warning" : s === "running" ? "accent" : s === "error" ? "error" : "neutral";

export function formatRelativeTime(isoString: string, nowMs = Date.now()): string {
  const parsed = Date.parse(isoString);
  if (!Number.isFinite(parsed)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 60) return "now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86400)}d`;
}

export interface SidebarProjectGroupProps {
  project: Project;
  sessions: Session[];
  activeSessionId: string | null;
  isCurrentProject: boolean;
  isCollapsed: boolean;
  canDeleteProject: boolean;
  onToggleCollapse: () => void;
  onSelectProject: (projectId: string) => void;
  onCreateSession: (projectId: string) => void;
  onSelectSession: (sessionId: string) => void;
  onRequestRenameProject: (project: Project) => void;
  onTogglePinProject: (project: Project) => void;
  onRequestDeleteProject: (project: Project) => void;
  onRequestRenameSession: (session: Session) => void;
  onTogglePinSession: (session: Session) => void;
  onRequestDeleteSession: (session: Session) => void;
}

export function SidebarProjectGroup({
  project,
  sessions,
  activeSessionId,
  isCurrentProject,
  isCollapsed,
  canDeleteProject,
  onToggleCollapse,
  onSelectProject,
  onCreateSession,
  onSelectSession,
  onRequestRenameProject,
  onTogglePinProject,
  onRequestDeleteProject,
  onRequestRenameSession,
  onTogglePinSession,
  onRequestDeleteSession,
}: SidebarProjectGroupProps) {
  const projectMenuItems: ContextMenuOption[] = [
    {
      label: "Rename",
      icon: renderCompactIcon(PencilSquareIcon),
      onClick: () => onRequestRenameProject(project),
    },
    {
      label: project.is_pinned ? "Unpin" : "Pin to top",
      icon: renderCompactIcon(project.is_pinned ? BookmarkSlashIcon : BookmarkIcon),
      onClick: () => onTogglePinProject(project),
    },
    { type: "divider" },
    {
      label: "Delete",
      icon: renderCompactIcon(TrashIcon),
      variant: "destructive",
      isDisabled: !canDeleteProject,
      onClick: () => onRequestDeleteProject(project),
    },
  ];

  const folderIcon = isCollapsed ? FolderIcon : FolderOpenIcon;
  const projectEndContent =
    project.is_pinned || sessions.length > 0 ? (
      <HStack gap={1} vAlign="center">
        {project.is_pinned && <Icon icon={BookmarkIcon} size="sm" color="secondary" />}
        {sessions.length > 0 && <Badge label={String(sessions.length)} variant="neutral" />}
      </HStack>
    ) : undefined;

  return (
    <VStack gap={0.5} width="100%">
      {/* Sibling ContextMenu on project header only so child session menus never trigger parent menus. */}
      <ContextMenu label={`${project.name} project actions`} items={projectMenuItems}>
        <SideNavItem
          size="sm"
          label={project.name}
          icon={renderCompactIcon(folderIcon)}
          isSelected={isCurrentProject && sessions.length === 0}
          endContent={projectEndContent}
          actions={
            <HStack gap={0.5} vAlign="center">
              <IconButton
                label={`New session in ${project.name}`}
                tooltip="New session"
                variant="ghost"
                size="sm"
                icon={renderCompactIcon(PlusIcon)}
                onClick={(e) => {
                  e.stopPropagation();
                  onCreateSession(project.id);
                }}
              />
              <IconButton
                label={isCollapsed ? `Expand ${project.name}` : `Collapse ${project.name}`}
                tooltip={isCollapsed ? "Expand project" : "Collapse project"}
                variant="ghost"
                size="sm"
                icon={renderCompactIcon(isCollapsed ? ChevronRightIcon : ChevronDownIcon)}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCollapse();
                }}
              />
            </HStack>
          }
          onClick={() => {
            if (!isCurrentProject) {
              onSelectProject(project.id);
              if (isCollapsed) onToggleCollapse();
            } else {
              onToggleCollapse();
            }
          }}
        />
      </ContextMenu>

      {!isCollapsed && sessions.length > 0 && (
        <VStack gap={0.5} paddingInlineStart={3} width="100%">
          {sessions.map((session) => {
            const ageLabel = formatRelativeTime(session.updated_at);
            const isLive =
              session.status === "running" ||
              session.status === "awaiting_approval" ||
              session.status === "error";
            const sessionEnd = isLive ? (
              <StatusDot
                variant={statusVariant(session.status)}
                label={session.status}
                isPulsing={session.status === "running"}
              />
            ) : session.is_pinned || ageLabel ? (
              <HStack gap={1} vAlign="center">
                {session.is_pinned && <Icon icon={BookmarkIcon} size="sm" color="secondary" />}
                {ageLabel && (
                  <Text type="supporting" color="secondary" hasTabularNumbers>
                    {ageLabel}
                  </Text>
                )}
              </HStack>
            ) : undefined;

            const sessionMenuItems: ContextMenuOption[] = [
              {
                label: "Rename",
                icon: renderCompactIcon(PencilSquareIcon),
                onClick: () => onRequestRenameSession(session),
              },
              {
                label: session.is_pinned ? "Unpin" : "Pin to top",
                icon: renderCompactIcon(session.is_pinned ? BookmarkSlashIcon : BookmarkIcon),
                onClick: () => onTogglePinSession(session),
              },
              { type: "divider" },
              {
                label: "Delete",
                icon: renderCompactIcon(TrashIcon),
                variant: "destructive",
                onClick: () => onRequestDeleteSession(session),
              },
            ];

            const item = (
              <SideNavItem
                size="sm"
                label={session.title}
                isSelected={session.id === activeSessionId}
                endContent={sessionEnd}
                onClick={() => onSelectSession(session.id)}
              />
            );

            return (
              <ContextMenu
                key={session.id}
                label={`${session.title} session actions`}
                items={sessionMenuItems}
              >
                {session.title.length > 24 ? (
                  <Tooltip content={session.title} placement="end" hasHoverIndication={false}>
                    {item}
                  </Tooltip>
                ) : (
                  item
                )}
              </ContextMenu>
            );
          })}
        </VStack>
      )}
    </VStack>
  );
}
