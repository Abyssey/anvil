import { Suspense } from "react";
import { ConfirmAlert, RenameDialog } from "@/shared/ui";
import { LazyDeleteProjectDialog, type Project } from "@/features/workspace";
import {
  LazyWorktreeMergeDialog,
  type Session,
  type WorkspaceKind,
  type WorktreeDeleteChoice,
  WorktreeDeleteDialog,
} from "@/features/sessions";
import {
  mergeSessionWorktree,
  removeProject,
  renameProject,
  renameSession,
} from "@/app/orchestration/workbenchActions";
import { useWorkbenchUiStore } from "@/app/workbenchUiStore";
import { sessionsForProject } from "./SidebarNav";

export type RenameTarget =
  | { kind: "project"; item: Project }
  | { kind: "session"; item: Session }
  | null;

export interface WorkspaceShellDialogsProps {
  activeSession: Session | null;
  activeTitle: string;
  workspaceKind: WorkspaceKind;
  isStreaming: boolean;
  sessions: Session[];
  isConfirmBusy: boolean;
  pendingSessionDelete: Session | null;
  pendingProjectDelete: Project | null;
  mergeDialogOpen: boolean;
  renameTarget: RenameTarget;
  onCancelSessionDelete: () => void;
  onConfirmSessionDelete: () => void;
  onConfirmWorktreeDelete: (choice: WorktreeDeleteChoice) => Promise<void>;
  onCloseMergeDialog: () => void;
  onCloseProjectDelete: () => void;
  onCloseRename: () => void;
}

export function WorkspaceShellDialogs({
  activeSession,
  activeTitle,
  workspaceKind,
  isStreaming,
  sessions,
  isConfirmBusy,
  pendingSessionDelete,
  pendingProjectDelete,
  mergeDialogOpen,
  renameTarget,
  onCancelSessionDelete,
  onConfirmSessionDelete,
  onConfirmWorktreeDelete,
  onCloseMergeDialog,
  onCloseProjectDelete,
  onCloseRename,
}: WorkspaceShellDialogsProps) {
  const pendingWorktreeDelete = useWorkbenchUiStore((s) => s.pendingWorktreeDelete);

  const confirmCopy = (() => {
    if (!pendingSessionDelete) return { title: "", description: "", actionLabel: "Delete Session" };
    const running =
      pendingSessionDelete.status === "running" ||
      (activeSession?.id === pendingSessionDelete.id && isStreaming);
    return {
      title: `Delete session "${pendingSessionDelete.title}"?`,
      description: running
        ? "This session is currently running. Deleting it will stop the active run and permanently remove its conversation history, artifacts, and turn snapshots."
        : "This permanently deletes the conversation history, artifacts, and turn snapshots for this session.",
      actionLabel: "Delete Session",
    };
  })();

  return (
    <>
      <ConfirmAlert
        isOpen={pendingSessionDelete !== null}
        isBusy={isConfirmBusy}
        title={confirmCopy.title}
        description={confirmCopy.description}
        actionLabel={confirmCopy.actionLabel}
        onCancel={onCancelSessionDelete}
        onConfirm={onConfirmSessionDelete}
      />
      <WorktreeDeleteDialog
        pending={pendingWorktreeDelete}
        isBusy={isConfirmBusy}
        onClose={() => useWorkbenchUiStore.getState().setPendingWorktreeDelete(null)}
        onConfirmChoice={onConfirmWorktreeDelete}
      />
      {mergeDialogOpen && activeSession && workspaceKind === "worktree" && (
        <Suspense fallback={null}>
          <LazyWorktreeMergeDialog
            isOpen={mergeDialogOpen}
            sessionId={activeSession.id}
            sessionTitle={activeTitle}
            onClose={onCloseMergeDialog}
            onMerge={(params) => mergeSessionWorktree(activeSession.id, params)}
          />
        </Suspense>
      )}
      {pendingProjectDelete && (
        <Suspense fallback={null}>
          <LazyDeleteProjectDialog
            project={pendingProjectDelete}
            sessionCount={sessionsForProject(sessions, pendingProjectDelete).length}
            onClose={onCloseProjectDelete}
            onConfirm={async (deleteWorkspace) => {
              if (pendingProjectDelete) await removeProject(pendingProjectDelete.id, deleteWorkspace);
            }}
          />
        </Suspense>
      )}
      <RenameDialog
        isOpen={renameTarget !== null}
        title={renameTarget?.kind === "project" ? "Rename Project" : "Rename Session"}
        label={renameTarget?.kind === "project" ? "Project Name" : "Session Title"}
        initialValue={
          renameTarget
            ? renameTarget.kind === "project"
              ? renameTarget.item.name
              : renameTarget.item.title
            : ""
        }
        maxLength={renameTarget?.kind === "project" ? 80 : 120}
        helperText={
          renameTarget?.kind === "project"
            ? "Updates the display name in Anvil only; your disk folder is unchanged."
            : undefined
        }
        onClose={onCloseRename}
        onSubmit={async (nextValue) => {
          if (!renameTarget) return;
          if (renameTarget.kind === "project") {
            await renameProject(renameTarget.item.id, nextValue);
          } else {
            await renameSession(renameTarget.item.id, nextValue);
          }
        }}
      />
    </>
  );
}
