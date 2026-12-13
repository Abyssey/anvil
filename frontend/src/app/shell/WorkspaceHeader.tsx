import { memo } from "react";
import {
  Badge,
  Button,
  HStack,
  IconButton,
  LayoutHeader,
  MoreMenu,
  StackItem,
  StatusDot,
  Text,
  Toolbar,
  Tooltip,
} from "@astryxdesign/core";
import {
  ArrowLeftIcon,
  CodeBracketSquareIcon,
  DocumentTextIcon,
  FolderIcon,
  GlobeAltIcon,
  MagnifyingGlassIcon,
} from "@heroicons/react/24/outline";
import { renderCompactIcon } from "@/shared/ui";
import { useSessionsStore, type WorkspaceKind, WorktreeBadge } from "@/features/sessions";
import { summarizeToolTarget } from "@/features/trail";
import { type RightDrawerTab, type WorkspaceView } from "@/app/workbenchUiStore";
import { DRAWER_TITLES } from "./RightInspectorDrawer";

export type DrawerKey = Exclude<RightDrawerTab, null>;

const DRAWER_ICONS: Record<DrawerKey, typeof FolderIcon> = {
  files: FolderIcon,
  diff: CodeBracketSquareIcon,
  artifacts: DocumentTextIcon,
  preview: GlobeAltIcon,
};

const HeaderLiveActivityPill = memo(function HeaderLiveActivityPill({
  workspacePath,
  onFocusTrail,
}: {
  workspacePath: string;
  onFocusTrail: () => void;
}) {
  const isStreaming = useSessionsStore((s) => s.isStreaming);
  const label = useSessionsStore((s) => {
    const pending = s.activeSession?.pending_interrupt;
    if (pending) {
      if (pending.kind === "user_question") return "Input needed";
      if (pending.kind === "plan_review") return "Plan review";
      if (pending.kind === "mcp_tool_approval") return "MCP approval";
      if (pending.kind === "file_approval") return "Edit approval";
      return "Shell approval";
    }
    if (!s.isStreaming || !s.streamingAssistant) return null;
    const calls = s.streamingAssistant.toolCalls;
    for (let i = calls.length - 1; i >= 0; i -= 1) {
      if (calls[i].status === "running") {
        return `${calls[i].name}: ${summarizeToolTarget(calls[i], workspacePath).slice(0, 28)}`;
      }
    }
    return s.streamingAssistant.hasTrailingAssistantText ? "Generating response" : "Reasoning";
  });

  if (!label) return null;
  return (
    <Button
      label={label}
      tooltip="Click to view active step in Trail"
      variant="secondary"
      size="sm"
      icon={
        <StatusDot
          variant={isStreaming ? "accent" : "warning"}
          label="Active step"
          isPulsing={isStreaming}
        />
      }
      onClick={onFocusTrail}
    />
  );
});

export interface WorkspaceHeaderProps {
  isCompactShell: boolean;
  activeTitle: string;
  workspacePath: string;
  workspaceKind: WorkspaceKind;
  worktreeBranch?: string | null;
  worktreePath?: string;
  isMergeDisabled: boolean;
  workspaceView: WorkspaceView;
  rightDrawerTab: RightDrawerTab;
  dirtyCount: number;
  artifactCount: number;
  onOpenMobileSidebar: () => void;
  onOpenMergeDialog: () => void;
  onOpenCommandPalette: () => void;
  onFocusTrail: () => void;
  onChangeWorkspaceView: (view: WorkspaceView) => void;
  onToggleDrawer: (tab: DrawerKey) => void;
  onOpenSettings: () => void;
}

export const WorkspaceHeader = memo(function WorkspaceHeader(p: WorkspaceHeaderProps) {
  const titleText = (
    <Text type="label" weight="semibold" maxLines={1}>
      {p.activeTitle}
    </Text>
  );

  if (p.isCompactShell) {
    return (
      <LayoutHeader hasDivider padding={2}>
        <HStack hAlign="between" vAlign="center" gap={2} width="100%">
          <StackItem size="fill">
            <HStack gap={2} vAlign="center" width="100%">
              <StackItem size="static">
                <IconButton
                  label="Open projects sidebar"
                  variant="ghost"
                  size="sm"
                  icon={renderCompactIcon("menu")}
                  onClick={p.onOpenMobileSidebar}
                />
              </StackItem>
              {p.workspaceView === "trail" && (
                <StackItem size="static">
                  <IconButton
                    label="Back to chat"
                    tooltip="Back to chat"
                    variant="ghost"
                    size="sm"
                    icon={renderCompactIcon(ArrowLeftIcon)}
                    onClick={() => p.onChangeWorkspaceView("chat")}
                  />
                </StackItem>
              )}
              <StackItem size="fill">
                {p.activeTitle.length > 24 ? (
                  <Tooltip content={p.activeTitle} placement="below" hasHoverIndication={false}>
                    {titleText}
                  </Tooltip>
                ) : (
                  titleText
                )}
              </StackItem>
              {p.workspaceKind === "worktree" && p.worktreeBranch && (
                <StackItem size="static">
                  <WorktreeBadge
                    branch={p.worktreeBranch}
                    workspacePath={p.worktreePath ?? ""}
                    isDisabled={p.isMergeDisabled}
                    onMergeClick={p.onOpenMergeDialog}
                  />
                </StackItem>
              )}
            </HStack>
          </StackItem>
          <StackItem size="static">
            <HStack gap={1} vAlign="center">
              <IconButton
                label="Search workspace"
                tooltip="Search (Ctrl+K)"
                variant="ghost"
                size="sm"
                icon={renderCompactIcon(MagnifyingGlassIcon)}
                onClick={p.onOpenCommandPalette}
              />
              <MoreMenu
                label="Workspace tools"
                alignment="end"
                size="sm"
                items={[
                  {
                    label: p.workspaceView === "trail" ? "Back to Chat" : "Open Trail",
                    onClick: () =>
                      p.onChangeWorkspaceView(p.workspaceView === "trail" ? "chat" : "trail"),
                  },
                  { label: "Settings", onClick: p.onOpenSettings },
                  {
                    label: p.artifactCount > 0 ? `Artifacts (${p.artifactCount})` : "Artifacts",
                    onClick: () => p.onToggleDrawer("artifacts"),
                  },
                  { label: "Files", onClick: () => p.onToggleDrawer("files") },
                  {
                    label: p.dirtyCount > 0 ? `Diff (${p.dirtyCount})` : "Diff",
                    onClick: () => p.onToggleDrawer("diff"),
                  },
                  { label: "Preview", onClick: () => p.onToggleDrawer("preview") },
                ]}
              />
            </HStack>
          </StackItem>
        </HStack>
      </LayoutHeader>
    );
  }

  return (
    <LayoutHeader padding={0}>
      <Toolbar
        label="Workspace header"
        size="sm"
        dividers={["bottom"]}
        startContent={
          <HStack gap={2} vAlign="center">
            {p.workspaceView === "trail" && (
              <Button
                label="Chat"
                tooltip="Back to chat"
                variant="ghost"
                size="sm"
                icon={renderCompactIcon(ArrowLeftIcon)}
                onClick={() => p.onChangeWorkspaceView("chat")}
              />
            )}
            {p.activeTitle.length > 24 ? (
              <Tooltip content={p.activeTitle} placement="below" hasHoverIndication={false}>
                {titleText}
              </Tooltip>
            ) : (
              titleText
            )}
            {p.workspaceKind === "worktree" && p.worktreeBranch && (
              <WorktreeBadge
                branch={p.worktreeBranch}
                workspacePath={p.worktreePath ?? ""}
                isDisabled={p.isMergeDisabled}
                onMergeClick={p.onOpenMergeDialog}
              />
            )}
          </HStack>
        }
        centerContent={
          <HeaderLiveActivityPill
            workspacePath={p.workspacePath}
            onFocusTrail={p.onFocusTrail}
          />
        }
        endContent={
          <HStack gap={1} vAlign="center" role="group" aria-label="Right inspector panels">
            {(["files", "diff", "artifacts", "preview"] as const).map((tab) => (
              <Button
                key={tab}
                label={DRAWER_TITLES[tab]}
                size="sm"
                variant={p.rightDrawerTab === tab ? "secondary" : "ghost"}
                icon={renderCompactIcon(DRAWER_ICONS[tab])}
                endContent={
                  tab === "diff" && p.dirtyCount > 0 ? (
                    <Badge label={String(p.dirtyCount)} variant="blue" />
                  ) : tab === "artifacts" && p.artifactCount > 0 ? (
                    <Badge label={String(p.artifactCount)} variant="neutral" />
                  ) : undefined
                }
                onClick={() => p.onToggleDrawer(tab)}
              />
            ))}
          </HStack>
        }
      />
    </LayoutHeader>
  );
});
