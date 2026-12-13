import { useState } from "react";
import {
  Badge,
  Divider,
  HStack,
  IconButton,
  Section,
  SideNavItem,
  StatusDot,
  Text,
  Tooltip,
  VStack,
  type StatusDotVariant,
} from "@astryxdesign/core";
import { BellIcon, BellSlashIcon } from "@heroicons/react/24/outline";
import {
  isDesktopNotificationsEnabled,
  requestDesktopNotificationPermission,
  setDesktopNotificationsEnabled,
} from "@/shared/notifications";
import { renderCompactIcon } from "@/shared/ui";
import type { Session, SessionAttentionKind } from "@/features/sessions";
import type { Project } from "@/features/workspace";

type InboxKind = "awaiting_approval" | "running" | "error" | "completed";

interface InboxEntry {
  session: Session;
  projectName: string;
  kind: InboxKind;
  priority: number;
}

const KIND_META: Record<
  InboxKind,
  {
    dot: StatusDotVariant;
    badge: "orange" | "blue" | "red" | "green";
    label: string;
    priority: number;
  }
> = {
  awaiting_approval: { dot: "warning", badge: "orange", label: "Approval", priority: 0 },
  running: { dot: "accent", badge: "blue", label: "Running", priority: 1 },
  error: { dot: "error", badge: "red", label: "Error", priority: 2 },
  completed: { dot: "success", badge: "green", label: "Done", priority: 3 },
};

function classifyInboxKind(
  session: Session,
  unread: SessionAttentionKind | undefined,
): InboxKind | null {
  if (session.status === "awaiting_approval" || unread === "awaiting_approval") {
    return "awaiting_approval";
  }
  if (session.status === "running") return "running";
  if (session.status === "error" || unread === "error") return "error";
  if (unread === "completed") return "completed";
  return null;
}

export interface SidebarInboxStripProps {
  sessions: readonly Session[];
  projects: readonly Project[];
  activeSessionId: string | null;
  unreadAttentionBySession: Readonly<Record<string, SessionAttentionKind>>;
  onSelectSession: (sessionId: string) => void;
}

export function SidebarInboxStrip({
  sessions,
  projects,
  activeSessionId,
  unreadAttentionBySession,
  onSelectSession,
}: SidebarInboxStripProps) {
  const [notifyEnabled, setNotifyEnabled] = useState(() => isDesktopNotificationsEnabled());

  const projectNames = new Map(projects.map((p) => [p.id, p.name]));
  const items: InboxEntry[] = [];
  for (const session of sessions) {
    const kind = classifyInboxKind(session, unreadAttentionBySession[session.id]);
    if (!kind) continue;
    const projectName =
      (session.project_id && projectNames.get(session.project_id)) ||
      projects.find((p) => p.path === session.workspace_path)?.name ||
      "Workspace";
    items.push({
      session,
      projectName,
      kind,
      priority: KIND_META[kind].priority,
    });
  }

  if (items.length === 0) return null;

  items.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const tb = Date.parse(b.session.updated_at);
    const ta = Date.parse(a.session.updated_at);
    return Number.isFinite(tb) && Number.isFinite(ta) ? tb - ta : 0;
  });

  const handleToggleNotify = async () => {
    if (notifyEnabled) {
      setDesktopNotificationsEnabled(false);
      setNotifyEnabled(false);
      return;
    }
    const perm = await requestDesktopNotificationPermission();
    const allow = perm === "granted" || perm === "unsupported";
    setDesktopNotificationsEnabled(allow);
    setNotifyEnabled(allow);
  };

  return (
    <>
      <Section variant="muted" padding={1.5}>
        <VStack gap={1} width="100%">
          <HStack hAlign="between" vAlign="center" paddingInline={1} width="100%">
            <HStack gap={1.5} vAlign="center">
              <Text type="supporting" weight="semibold" color="secondary">
                Inbox
              </Text>
              <Badge label={String(items.length)} variant="neutral" />
            </HStack>
            <IconButton
              label={notifyEnabled ? "Disable desktop notifications" : "Enable desktop notifications"}
              tooltip={
                notifyEnabled
                  ? "Disable desktop notifications"
                  : "Enable desktop alerts for completion and approvals"
              }
              variant="ghost"
              size="sm"
              icon={renderCompactIcon(notifyEnabled ? BellIcon : BellSlashIcon)}
              onClick={() => void handleToggleNotify()}
            />
          </HStack>
          <VStack gap={0.5} width="100%">
            {items.map(({ session, projectName, kind }) => {
              const meta = KIND_META[kind];
              const row = (
                <SideNavItem
                  key={session.id}
                  size="sm"
                  label={session.title}
                  isSelected={session.id === activeSessionId}
                  icon={
                    <StatusDot
                      variant={meta.dot}
                      label={meta.label}
                      isPulsing={kind === "running"}
                    />
                  }
                  endContent={<Badge label={meta.label} variant={meta.badge} />}
                  onClick={() => onSelectSession(session.id)}
                />
              );
              return (
                <Tooltip
                  key={session.id}
                  content={`${projectName} · ${session.title} (${meta.label})`}
                  placement="end"
                  hasHoverIndication={false}
                >
                  {row}
                </Tooltip>
              );
            })}
          </VStack>
        </VStack>
      </Section>
      <Divider />
    </>
  );
}
