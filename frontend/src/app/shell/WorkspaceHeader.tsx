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
  ArrowDownTrayIcon,
  ArrowLeftIcon,
  CodeBracketSquareIcon,
  DocumentTextIcon,
  FolderIcon,
  MagnifyingGlassIcon,
  MoonIcon,
  SunIcon,
} from "@heroicons/react/24/outline";
import { renderCompactIcon } from "@/shared/ui";
import { type WorkspaceKind, WorktreeBadge } from "@/features/sessions";
import { type RightDrawerTab, type WorkspaceView } from "@/app/workbenchUiStore";
import { DRAWER_TITLES } from "./RightInspectorDrawer";

export type DrawerKey = Exclude<RightDrawerTab, null>;

const DRAWER_ICONS: Record<DrawerKey, typeof FolderIcon> = {
  files: FolderIcon,
  diff: CodeBracketSquareIcon,
  artifacts: DocumentTextIcon,
};

export interface WorkspaceHeaderProps {
  isCompactShell: boolean;
  activeTitle: string;
  workspaceKind: WorkspaceKind;
  worktreeBranch?: string | null;
  worktreePath?: string;
  isMergeDisabled: boolean;
  canExportMarkdown: boolean;
  liveActivityLabel: string | null;
  isStreaming: boolean;
  workspaceView: WorkspaceView;
  rightDrawerTab: RightDrawerTab;
  dirtyCount: number;
  artifactCount: number;
  effectiveDark: boolean;
  onOpenMobileSidebar: () => void;
  onOpenMergeDialog: () => void;
  onOpenCommandPalette: () => void;
  onExportMarkdown: () => void;
  onToggleColorMode: () => void;
  onFocusTrail: () => void;
  onChangeWorkspaceView: (view: WorkspaceView) => void;
  onToggleDrawer: (tab: DrawerKey) => void;
  onOpenSettings: () => void;
}

export function WorkspaceHeader(p: WorkspaceHeaderProps) {
  const titleText = (
    <Text type="label" weight="semibold" maxLines={1}>
      {p.activeTitle}
    </Text>
  );
  const themeLabel = p.effectiveDark ? "Switch to light mode" : "Switch to dark mode";
  const ThemeIcon = p.effectiveDark ? SunIcon : MoonIcon;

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
              <IconButton
                label={themeLabel}
                tooltip={themeLabel}
                variant="ghost"
                size="sm"
                icon={renderCompactIcon(ThemeIcon)}
                onClick={p.onToggleColorMode}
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
                  ...(p.canExportMarkdown
                    ? [{ label: "Export Markdown", onClick: p.onExportMarkdown }]
                    : []),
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
          p.liveActivityLabel ? (
            <Button
              label={p.liveActivityLabel}
              tooltip="클릭하여 Trail에서 현재 실행 단계 보기"
              variant="secondary"
              size="sm"
              icon={
                <StatusDot
                  variant={p.isStreaming ? "accent" : "warning"}
                  label="Active step"
                  isPulsing={p.isStreaming}
                />
              }
              onClick={p.onFocusTrail}
            />
          ) : undefined
        }
        endContent={
          <HStack gap={1} vAlign="center">
            <HStack gap={1} vAlign="center" role="group" aria-label="Right inspector panels">
              {p.canExportMarkdown && (
                <IconButton
                  label="Export session as Markdown"
                  tooltip="Export session as Markdown (.md)"
                  size="sm"
                  variant="ghost"
                  icon={renderCompactIcon(ArrowDownTrayIcon)}
                  onClick={p.onExportMarkdown}
                />
              )}
              {(["files", "diff", "artifacts"] as const).map((tab) => (
                <Button
                  key={tab}
                  label={DRAWER_TITLES[tab]}
                  size="sm"
                  variant={p.rightDrawerTab === tab ? "secondary" : "ghost"}
                  icon={renderCompactIcon(DRAWER_ICONS[tab])}
                  endContent={
                    tab === "diff" && p.dirtyCount > 0 ? (
                      <Badge label={String(p.dirtyCount)} variant="info" />
                    ) : tab === "artifacts" && p.artifactCount > 0 ? (
                      <Badge label={String(p.artifactCount)} variant="neutral" />
                    ) : undefined
                  }
                  onClick={() => p.onToggleDrawer(tab)}
                />
              ))}
            </HStack>
            <IconButton
              label={themeLabel}
              tooltip={themeLabel}
              size="sm"
              variant="ghost"
              icon={renderCompactIcon(ThemeIcon)}
              onClick={p.onToggleColorMode}
            />
          </HStack>
        }
      />
    </LayoutHeader>
  );
}
