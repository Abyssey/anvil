import { useCallback, useEffect, useState } from "react";
import { Badge, Button, CodeBlock, HStack, List, ListItem, Text, VStack } from "@astryxdesign/core";
import { ArrowUturnLeftIcon, TrashIcon } from "@heroicons/react/24/outline";
import { inferCodeLanguage } from "@/shared/codeLanguage";
import { ConfirmAlert, smIcon } from "@/shared/ui";
import { useWorkspaceStore } from "../store";
import type { FileDiff } from "../types";

type DiffRevertTarget = { scope: "all" } | { scope: "file"; path: string };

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

export function DiffDrawer({
  activeSessionId,
  isStreaming,
  onRevertDiffFiles,
}: DiffDrawerProps) {
  const workspacePath = useWorkspaceStore((s) => s.workspacePath);
  const diff = useWorkspaceStore((s) => s.diff);
  const diffFocus = useWorkspaceStore((s) => s.diffFocus);
  const refreshDiff = useWorkspaceStore((s) => s.refreshDiff);

  const files = diff?.files ?? [];
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<DiffRevertTarget | null>(null);
  const [isReverting, setIsReverting] = useState(false);

  useEffect(() => {
    setSelectedPath(null);
    setConfirmTarget(null);
    setIsReverting(false);
  }, [activeSessionId, workspacePath]);

  useEffect(() => {
    if (diffFocus?.path) setSelectedPath(diffFocus.path);
    else if (!selectedPath && files.length > 0) setSelectedPath(files[0].path);
  }, [diffFocus, files, selectedPath]);

  const activeFile = files.find((f) => f.path === selectedPath) ?? files[0] ?? null;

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
                icon={smIcon(TrashIcon)}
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
        {files.length === 0 ? (
          <Text color="secondary">Working tree is clean.</Text>
        ) : (
          <>
            <List density="compact" hasDividers={false}>
              {files.map((file) => (
                <ListItem
                  key={file.path}
                  label={file.path}
                  isSelected={activeFile?.path === file.path}
                  endContent={
                    <Badge
                      label={file.status}
                      variant={file.status === "deleted" ? "error" : "info"}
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
                    icon={smIcon(ArrowUturnLeftIcon)}
                    isDisabled={isStreaming || isReverting}
                    onClick={() => setConfirmTarget({ scope: "file", path: activeFile.path })}
                  />
                }
                code={formatFileDiff(activeFile)}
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
}
