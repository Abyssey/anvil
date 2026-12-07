import { useCallback, useEffect, useState } from "react";
import {
  Banner,
  HStack,
  IconButton,
  StackItem,
  Text,
  TextInput,
  TreeList,
  VStack,
} from "@astryxdesign/core";
import {
  ArrowPathIcon,
  DocumentPlusIcon,
  FolderPlusIcon,
} from "@heroicons/react/24/outline";
import { formatErrorMessage } from "@/shared/errors";
import { renderCompactIcon } from "@/shared/ui";
import { workspaceApi } from "../api";
import { useWorkspaceStore } from "../store";
import type { FilePreview, TreeNode } from "../types";
import {
  CreateEntryDialog,
  type CreateTarget,
  DeleteEntryConfirm,
  type DeleteTarget,
  MoveEntryDialog,
  type MoveTarget,
} from "./FileEntryDialogs";
import { FilePreviewPane } from "./FilePreviewPane";
import {
  ancestorDirectoryPaths,
  buildWorkspaceTreeItems,
  filterTree,
  mergeChildren,
} from "./FileTreeItems";

export function FileExplorerDrawer() {
  const workspacePath = useWorkspaceStore((s) => s.workspacePath);
  const workspaceInfo = useWorkspaceStore((s) => s.workspaceInfo);
  const treeRevision = useWorkspaceStore((s) => s.treeRevision);
  const fileFocus = useWorkspaceStore((s) => s.fileFocus);
  const setFileFocus = useWorkspaceStore((s) => s.setFileFocus);

  const [nodes, setNodes] = useState<TreeNode[]>([]);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set());
  const [treeEpoch, setTreeEpoch] = useState(0);
  const [filterQuery, setFilterQuery] = useState("");
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [openEditOnPreview, setOpenEditOnPreview] = useState(false);
  const [createTarget, setCreateTarget] = useState<CreateTarget>(null);
  const [moveTarget, setMoveTarget] = useState<MoveTarget>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadTree = useCallback(async () => {
    if (!workspacePath) return;
    setError(null);
    try {
      setNodes(await workspaceApi.getWorkspaceTree(workspacePath, "", 4));
      setTreeEpoch((n) => n + 1);
    } catch (err) {
      setError(formatErrorMessage(err, "Failed to load files"));
    }
  }, [workspacePath]);

  const syncWorkspaceState = useCallback(async () => {
    await loadTree();
    useWorkspaceStore.getState().bumpTreeRevision();
    if (workspacePath) void useWorkspaceStore.getState().refreshDiff(workspacePath);
  }, [loadTree, workspacePath]);

  useEffect(() => {
    setPreview(null);
    setOpenEditOnPreview(false);
    setFilterQuery("");
    setExpandedDirs(new Set());
    void loadTree();
  }, [loadTree]);

  useEffect(() => {
    if (treeRevision > 0) void loadTree();
  }, [treeRevision, loadTree]);

  const handleLoadDeepFolder = useCallback(
    async (node: TreeNode) => {
      if (!workspacePath) return;
      try {
        const deeper = await workspaceApi.getWorkspaceTree(workspacePath, node.path, 3);
        if (deeper.length > 0) {
          setNodes((prev) => mergeChildren(prev, node.path, deeper));
          setExpandedDirs((prev) => {
            const next = new Set(prev);
            for (const dir of ancestorDirectoryPaths(node.path)) {
              next.add(dir);
            }
            return next;
          });
          setTreeEpoch((n) => n + 1);
        }
      } catch (err) {
        setError(formatErrorMessage(err, "Failed to load folder"));
      }
    },
    [workspacePath],
  );

  const handleOpenFile = useCallback(
    async (relPath: string, edit = false) => {
      try {
        setOpenEditOnPreview(edit);
        setPreview(await workspaceApi.getWorkspaceFile(workspacePath, relPath));
      } catch (err) {
        setError(formatErrorMessage(err, "Failed to read file"));
      }
    },
    [workspacePath],
  );

  useEffect(() => {
    if (!fileFocus || !workspacePath) return;
    const targetPath = fileFocus.path;
    setFileFocus(null);
    void handleOpenFile(targetPath, false);
  }, [fileFocus, workspacePath, setFileFocus, handleOpenFile]);

  const handleSaveFile = async (relPath: string, content: string) => {
    const saved = await workspaceApi.writeWorkspaceFile(workspacePath, relPath, content, false);
    setOpenEditOnPreview(false);
    setPreview(saved);
    await syncWorkspaceState();
  };

  const handleCreateEntry = async (kind: "file" | "folder", relPath: string) => {
    if (kind === "folder") {
      await workspaceApi.createWorkspaceFolder(workspacePath, relPath);
      await syncWorkspaceState();
      return;
    }
    const created = await workspaceApi.writeWorkspaceFile(workspacePath, relPath, "", true);
    setOpenEditOnPreview(true);
    setPreview(created);
    await syncWorkspaceState();
  };

  const handleMoveEntry = async (srcPath: string, dstPath: string) => {
    const res = await workspaceApi.moveWorkspaceEntry(workspacePath, srcPath, dstPath);
    if (preview && preview.path === srcPath) {
      await handleOpenFile(res.dst_path, false);
    } else if (preview && preview.path.startsWith(`${srcPath}/`)) {
      await handleOpenFile(`${res.dst_path}/${preview.path.slice(srcPath.length + 1)}`, false);
    }
    await syncWorkspaceState();
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || isDeleting) return;
    setIsDeleting(true);
    setError(null);
    try {
      await workspaceApi.deleteWorkspaceEntry(workspacePath, deleteTarget.path);
      if (
        preview &&
        (preview.path === deleteTarget.path ||
          (deleteTarget.isDir && preview.path.startsWith(`${deleteTarget.path}/`)))
      ) {
        setPreview(null);
      }
      setDeleteTarget(null);
      await syncWorkspaceState();
    } catch (err) {
      setError(formatErrorMessage(err, "Failed to delete entry"));
      setDeleteTarget(null);
    } finally {
      setIsDeleting(false);
    }
  };

  const handleDownloadFile = useCallback(
    async (relPath: string) => {
      if (!workspacePath) return;
      setError(null);
      try {
        await workspaceApi.downloadWorkspaceFile(workspacePath, relPath);
      } catch (err) {
        setError(formatErrorMessage(err, "Failed to download file"));
      }
    },
    [workspacePath],
  );

  const isFiltering = filterQuery.trim().length > 0;
  const treeItems = buildWorkspaceTreeItems(filterTree(nodes, filterQuery), {
    isFiltering,
    expandedDirs,
    onLoadDeepFolder: (node) => void handleLoadDeepFolder(node),
    onOpenFile: (relPath) => void handleOpenFile(relPath, false),
    onDownloadFile: (relPath) => void handleDownloadFile(relPath),
    onRequestCreate: setCreateTarget,
    onRequestMove: setMoveTarget,
    onRequestDelete: setDeleteTarget,
  });

  return (
    <>
      {preview ? (
        <FilePreviewPane
          preview={preview}
          initialEditing={openEditOnPreview}
          onBack={() => {
            setPreview(null);
            setOpenEditOnPreview(false);
          }}
          onSaveContent={handleSaveFile}
          onDownload={(p) => void handleDownloadFile(p)}
          onRequestMove={(p) => setMoveTarget({ path: p, isDir: false })}
          onRequestDelete={(p) => setDeleteTarget({ path: p, isDir: false })}
        />
      ) : (
        <VStack gap={3} padding={3}>
          <HStack hAlign="between" vAlign="center" gap={2}>
            <StackItem size="fill">
              <Text type="label" weight="semibold" maxLines={1}>
                {workspaceInfo?.name ? `${workspaceInfo.name} Files` : "Workspace Files"}
              </Text>
            </StackItem>
            <StackItem size="static">
              <HStack gap={1} vAlign="center">
                <IconButton
                  label="New file"
                  tooltip="New file"
                  size="sm"
                  variant="ghost"
                  icon={renderCompactIcon(DocumentPlusIcon)}
                  isDisabled={!workspacePath}
                  onClick={() => setCreateTarget({ kind: "file", prefix: "" })}
                />
                <IconButton
                  label="New folder"
                  tooltip="New folder"
                  size="sm"
                  variant="ghost"
                  icon={renderCompactIcon(FolderPlusIcon)}
                  isDisabled={!workspacePath}
                  onClick={() => setCreateTarget({ kind: "folder", prefix: "" })}
                />
                <IconButton
                  label="Refresh"
                  tooltip="Refresh files"
                  size="sm"
                  variant="ghost"
                  icon={renderCompactIcon(ArrowPathIcon)}
                  onClick={() => void loadTree()}
                />
              </HStack>
            </StackItem>
          </HStack>
          <TextInput
            label="Filter files"
            isLabelHidden
            width="100%"
            hasClear
            value={filterQuery}
            onChange={setFilterQuery}
            placeholder="Filter files..."
          />
          {error && <Banner status="error" title={error} />}
          {treeItems.length > 0 ? (
            <TreeList
              key={isFiltering ? `filter:${filterQuery}` : `root:${workspacePath}:${treeEpoch}`}
              density="compact"
              variant="lineGuides"
              items={treeItems}
            />
          ) : (
            <Text type="supporting" color="secondary">
              {isFiltering ? "No matching files." : "No files found in this folder."}
            </Text>
          )}
        </VStack>
      )}

      <CreateEntryDialog
        target={createTarget}
        onClose={() => setCreateTarget(null)}
        onSubmit={handleCreateEntry}
      />
      <MoveEntryDialog
        target={moveTarget}
        onClose={() => setMoveTarget(null)}
        onSubmit={handleMoveEntry}
      />
      <DeleteEntryConfirm
        target={deleteTarget}
        isBusy={isDeleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </>
  );
}
