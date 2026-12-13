import { memo, useMemo, useState } from "react";
import {
  Badge,
  Button,
  DropdownMenu,
  HStack,
  IconButton,
  Kbd,
  StatusDot,
} from "@astryxdesign/core";
import {
  AtSymbolIcon,
  CheckIcon,
  CommandLineIcon,
  PhotoIcon,
  PlusIcon,
  ShieldCheckIcon,
  StopIcon,
} from "@heroicons/react/24/outline";
import { ConfirmAlert, renderCompactIcon } from "@/shared/ui";
import { computeContextUsage } from "../contextUsage";
import { useSessionsStore } from "../store";
import type { RunMode, WorkspaceKind } from "../types";
import { ComposerUploadDialog } from "./ComposerAttachmentTray";
import { ContextUsageMeter } from "./ContextUsageMeter";

const CONTEXT_METER_VISIBLE_PERCENT = 60;

const LiveContextUsageMeter = memo(function LiveContextUsageMeter({
  contextWindowLimit,
  isNarrow,
  isStreaming,
  isCompacting,
  onCompact,
}: {
  contextWindowLimit: number;
  isNarrow: boolean;
  isStreaming: boolean;
  isCompacting: boolean;
  onCompact: () => void;
}) {
  const messages = useSessionsStore((s) => s.messages);
  const streamingAssistant = useSessionsStore((s) => s.streamingAssistant);
  const usage = useMemo(
    () => computeContextUsage(messages, streamingAssistant, contextWindowLimit),
    [messages, streamingAssistant, contextWindowLimit],
  );
  if (!isCompacting && usage.percent < CONTEXT_METER_VISIBLE_PERCENT) return null;
  return (
    <ContextUsageMeter
      usage={usage}
      isNarrow={isNarrow}
      isStreaming={isStreaming}
      isCompacting={isCompacting}
      onCompact={onCompact}
    />
  );
});

export interface ComposerSendActionsProps {
  isNarrow: boolean;
  onSteer: () => void;
  onStop: () => void;
}

export function ComposerSendActions({ isNarrow, onSteer, onStop }: ComposerSendActionsProps) {
  return (
    <HStack gap={1} vAlign="center">
      <Button
        label="Steer"
        variant="secondary"
        size="sm"
        tooltip="Steer active run immediately"
        onClick={onSteer}
      />
      {!isNarrow && <Kbd keys="mod+enter" />}
      <IconButton
        label="Stop generation"
        tooltip="Stop"
        variant="ghost"
        size="sm"
        icon={renderCompactIcon(StopIcon)}
        onClick={onStop}
      />
    </HStack>
  );
}

export interface ComposerFooterBarProps {
  mode: RunMode;
  isStreaming: boolean;
  hasPendingInterrupt: boolean;
  isCompacting: boolean;
  isNarrow: boolean;
  canOpenMentions: boolean;
  canAttachFiles: boolean;
  attachmentCount: number;
  contextWindowLimit: number;
  workspaceKind?: WorkspaceKind;
  showWorkspaceModePicker?: boolean;
  isSwitchingWorkspaceMode?: boolean;
  onSetWorkspaceMode?: (kind: WorkspaceKind) => Promise<void>;
  onSetMode: (mode: RunMode) => Promise<void>;
  onToggleSlash: () => void;
  onToggleMention: () => void;
  onSelectAttachmentFiles: (files: File[]) => void;
  onCompact: () => void;
}

export function ComposerFooterBar(p: ComposerFooterBarProps) {
  const [uploadOpen, setUploadOpen] = useState(false);
  const [confirmAutoOpen, setConfirmAutoOpen] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const controlsDisabled = p.isStreaming || p.hasPendingInterrupt || p.isCompacting;
  const modeDisabled = p.isStreaming || p.hasPendingInterrupt;

  const handleConfirmAuto = () => {
    setConfirmBusy(true);
    void p.onSetMode("auto").finally(() => {
      setConfirmBusy(false);
      setConfirmAutoOpen(false);
    });
  };

  return (
    <>
      <HStack gap={1.5} vAlign="center" wrap="wrap">
        <DropdownMenu
          placement="above"
          alignment="start"
          hasChevron={false}
          menuWidth={240}
          renderTrigger={(triggerProps) => (
            <IconButton
              {...triggerProps}
              label="Add context or files"
              tooltip="Add photos, files, @mentions, or /commands"
              variant={p.attachmentCount > 0 ? "secondary" : "ghost"}
              size="sm"
              isDisabled={controlsDisabled}
              icon={renderCompactIcon(PlusIcon)}
            />
          )}
          items={[
            {
              id: "upload",
              label: "Upload photos & files",
              icon: renderCompactIcon(PhotoIcon),
              isDisabled: controlsDisabled || !p.canAttachFiles,
              onClick: () => setUploadOpen(true),
            },
            {
              id: "mention",
              label: "Reference workspace files (@)",
              icon: renderCompactIcon(AtSymbolIcon),
              isDisabled: controlsDisabled || !p.canOpenMentions,
              onClick: p.onToggleMention,
            },
            {
              id: "slash",
              label: "Commands & skills (/)",
              icon: renderCompactIcon(CommandLineIcon),
              isDisabled: controlsDisabled,
              onClick: p.onToggleSlash,
            },
          ]}
        />
        {p.mode === "ask" ? (
          <Badge label="Read-only review" variant="neutral" />
        ) : (
          <DropdownMenu
            placement="above"
            alignment="start"
            menuWidth={280}
            button={{
              label: p.mode === "auto" ? "Full auto" : "Ask before edits",
              variant: "ghost",
              size: "sm",
              isDisabled: modeDisabled,
              tooltip:
                p.mode === "auto"
                  ? "Full auto active: edits and shell commands run without approval prompts"
                  : undefined,
              icon:
                p.mode === "auto" ? (
                  <StatusDot variant="warning" label="Full auto active" />
                ) : (
                  renderCompactIcon(ShieldCheckIcon)
                ),
            }}
            items={[
              {
                id: "approve",
                label: "Ask before edits",
                description: "Confirm file writes and mutating shell commands",
                icon: p.mode !== "auto" ? renderCompactIcon(CheckIcon) : undefined,
                onClick: () => void p.onSetMode("approve"),
              },
              {
                id: "auto",
                label: "Full auto",
                description: "Run edits and verification commands without prompts",
                icon: p.mode === "auto" ? renderCompactIcon(CheckIcon) : undefined,
                onClick: () => {
                  if (p.mode !== "auto") setConfirmAutoOpen(true);
                },
              },
            ]}
          />
        )}
        {p.showWorkspaceModePicker && p.onSetWorkspaceMode && (
          <DropdownMenu
            placement="above"
            alignment="start"
            menuWidth={260}
            button={{
              label: p.workspaceKind === "worktree" ? "Worktree" : "Local",
              variant: "ghost",
              size: "sm",
              isDisabled: controlsDisabled || Boolean(p.isSwitchingWorkspaceMode),
            }}
            items={[
              {
                id: "local",
                label: "Local",
                description: "Work directly in the current checkout folder",
                icon: p.workspaceKind !== "worktree" ? renderCompactIcon(CheckIcon) : undefined,
                onClick: () => void p.onSetWorkspaceMode?.("local"),
              },
              {
                id: "worktree",
                label: "Worktree",
                description: "Isolate work on a dedicated Git worktree branch",
                icon: p.workspaceKind === "worktree" ? renderCompactIcon(CheckIcon) : undefined,
                onClick: () => void p.onSetWorkspaceMode?.("worktree"),
              },
            ]}
          />
        )}
        <LiveContextUsageMeter
          contextWindowLimit={p.contextWindowLimit}
          isNarrow={p.isNarrow}
          isStreaming={p.isStreaming}
          isCompacting={p.isCompacting}
          onCompact={p.onCompact}
        />
      </HStack>
      <ComposerUploadDialog
        isOpen={uploadOpen}
        count={p.attachmentCount}
        isDisabled={controlsDisabled || !p.canAttachFiles}
        onClose={() => setUploadOpen(false)}
        onSelectFiles={p.onSelectAttachmentFiles}
      />
      <ConfirmAlert
        isOpen={confirmAutoOpen}
        isBusy={confirmBusy}
        title="Enable Full auto mode?"
        description="Edits and shell commands in this session will execute automatically without approval prompts."
        actionLabel="Enable Full auto"
        onCancel={() => {
          if (!confirmBusy) setConfirmAutoOpen(false);
        }}
        onConfirm={handleConfirmAuto}
      />
    </>
  );
}
