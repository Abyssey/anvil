import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  CodeBlock,
  ContextMenu,
  HStack,
  List,
  ListItem,
  Text,
  VStack,
} from "@astryxdesign/core";
import { ArrowDownTrayIcon, ArrowUturnLeftIcon, TrashIcon } from "@heroicons/react/24/outline";
import { inferCodeLanguage } from "@/shared/codeLanguage";
import { formatErrorMessage } from "@/shared/errors";
import { ConfirmAlert, renderCompactIcon } from "@/shared/ui";
import { workspaceApi } from "../api";
import { useWorkspaceStore } from "../store";
import type { FileDiff } from "../types";

type DiffRevertTarget = { scope: "all" } | { scope: "file"; path: string };
const EMPTY_FILES: FileDiff[] = [];

function formatFileDiff(file: FileDiff): string {
  if (file.status === "untracked") {
    const lines = (file.preview_content ?? "").split("\n");
    return [
      "--- /dev/null",
      `+++ b/${file.path}`,
      `@@ -0,0 +1,${lines.length} @@`,
      ...lines.map((l) => `+${l}`),
    ].join("\n");
  }
  return [
    `--- a/${file.path}`,
    `+++ b/${file.path}`,
    ...file.hunks.flatMap((h) => [h.header, ...h.lines]),
  ].join("\n");
}

export interface DiffDrawerProps {
  activeSessionId: string | null;
  isStreaming: boolean;
  onRevertDiffFiles: (files?: string[]) => Promise<void>;
}

export const DiffDrawer = memo(function DiffDrawer({
  activeSessionId,
  isStreaming,
  onRevertDiffFiles,
}: DiffDrawerProps) {
  const workspacePath = useWorkspaceStore((s) => s.workspacePath);
  const workspaceInfo = useWorkspaceStore((s) => s.workspaceInfo);
  const diff = useWorkspaceStore((s) => s.diff);
  const diffFocus = useWorkspaceStore((s) => s.diffFocus);
  const refreshDiff = useWorkspaceStore((s) => s.refreshDiff);

  const files = diff?.files ?? EMPTY_FILES;
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<DiffRevertTarget | null>(null);
  const [isReverting, setIsReverting] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedPath(null);
    setConfirmTarget(null);
    setIsReverting(false);
    setDownloadError(null);
  }, [activeSessionId, workspacePath]);

  useEffect(() => {
    if (diffFocus?.path) setSelectedPath(diffFocus.path);
    else if (!selectedPath && files.length > 0) setSelectedPath(files[0].path);
  }, [diffFocus, files, selectedPath]);

  const activeFile = files.find((f) => f.path === selectedPath) ?? files[0] ?? null;
  const activeDiffCode = useMemo(
    () => (activeFile ? formatFileDiff(activeFile) : ""),
    [activeFile],
  );

  const handleConfirmRevert = useCallback(async () => {
    if (!confirmTarget || isReverting) return;
    setIsReverting(true);
    try {
      if (confirmTarget.scope === "all") {
        await onRevertDiffFiles(undefined);
        setSelectedPath(null);
      } else {
        await onRevertDiffFiles([confirmTarget.path]);
        if (selectedPath === confirmTarget.path) setSelectedPath(null);
      }
      setConfirmTarget(null);
    } catch {
      /* Surfaced via caller */
    } finally {
      setIsReverting(false);
    }
  }, [confirmTarget, isReverting, onRevertDiffFiles, selectedPath]);

  const handleDownloadFile = useCallback(
    async (relPath: string) => {
      if (!workspacePath) return;
      setDownloadError(null);
      try {
        await workspaceApi.downloadWorkspaceFile(workspacePath, relPath);
      } catch (err) {
        setDownloadError(formatErrorMessage(err, "Failed to download file"));
      }
    },
    [workspacePath],
  );

  const isAll = confirmTarget?.scope === "all";
  const targetName = confirmTarget?.scope === "file" ? confirmTarget.path : "this file";
  const allDesc =
    `Discards uncommitted changes across all ${files.length} modified or untracked ` +
    `${files.length === 1 ? "file" : "files"} in this Git repository. This cannot be undone.`;
  const fileDesc =
    `Discards uncommitted changes to ${targetName} and restores it to HEAD ` +
    `(or removes it if untracked). This cannot be undone.`;

  return (
    <>
      <VStack gap={3} padding={3}>
        <HStack hAlign="between" vAlign="center">
          <Text type="label" weight="semibold">{`Working Tree Changes (${files.length})`}</Text>
          <HStack gap={1.5} vAlign="center">
            {files.length > 0 && (
              <Button
                label="Discard All"
                size="sm"
                variant="ghost"
                icon={renderCompactIcon(TrashIcon)}
                isDisabled={isStreaming || isReverting}
                onClick={() => setConfirmTarget({ scope: "all" })}
              />
            )}
            <Button
              label="Refresh"
              size="sm"
              variant="ghost"
              onClick={() => void refreshDiff()}
            />
          </HStack>
        </HStack>
        {downloadError && (
          <Text type="supporting" color="secondary">
            {downloadError}
          </Text>
        )}
        {files.length === 0 ? (
          workspaceInfo && !workspaceInfo.is_git_repo ? (
            <VStack gap={1.5}>
              <Text color="secondary">Working tree diff requires a Git repository.</Text>
              <Text type="supporting" color="secondary">
                Initialize Git in this folder (`git init`) to inspect uncommitted changes and revert individual hunks.
              </Text>
            </VStack>
          ) : (
            <Text color="secondary">Working tree is clean.</Text>
          )
        ) : (
          <>
            <List density="compact" hasDividers={false}>
              {files.map((file) => (
                <ListItem
                  key={file.path}
                  label={
                    <ContextMenu
                      size="sm"
                      label={`File actions for ${file.path}`}
                      items={[
                        {
                          label: "Download",
                          icon: renderCompactIcon(ArrowDownTrayIcon),
                          isDisabled: file.status === "deleted",
                          onClick: () => void handleDownloadFile(file.path),
                        },
                      ]}
                    >
                      {file.path}
                    </ContextMenu>
                  }
                  isSelected={activeFile?.path === file.path}
                  endContent={
                    <Badge
                      label={file.status}
                      variant={file.status === "deleted" ? "red" : "blue"}
                    />
                  }
                  onClick={() => setSelectedPath(file.path)}
                />
              ))}
            </List>
            {activeFile && (
              <CodeBlock
                title={
                  diffFocus?.path === activeFile.path && diffFocus.hunkName
                    ? `${activeFile.path} (${diffFocus.hunkName})`
                    : activeFile.path
                }
                endContent={
                  <Button
                    label="Revert File"
                    size="sm"
                    variant="ghost"
                    icon={renderCompactIcon(ArrowUturnLeftIcon)}
                    isDisabled={isStreaming || isReverting}
                    onClick={() => setConfirmTarget({ scope: "file", path: activeFile.path })}
                  />
                }
                code={activeDiffCode}
                language={inferCodeLanguage(activeFile.path)}
                isDiff
                hasLineNumbers
                maxHeight={400}
                width="100%"
              />
            )}
          </>
        )}
      </VStack>
      <ConfirmAlert
        isOpen={confirmTarget !== null}
        isBusy={isReverting}
        title={
          isAll
            ? "Discard all working tree changes?"
            : `Revert ${confirmTarget?.scope === "file" ? confirmTarget.path : "file"}?`
        }
        description={isAll ? allDesc : fileDesc}
        actionLabel={isAll ? "Discard All" : "Revert File"}
        onCancel={() => setConfirmTarget(null)}
        onConfirm={() => void handleConfirmRevert()}
      />
    </>
  );
});
