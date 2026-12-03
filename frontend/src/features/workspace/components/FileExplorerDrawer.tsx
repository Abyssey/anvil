import { useCallback, useEffect, useState } from "react";
import {
  Button,
  CodeBlock,
  ContextMenu,
  HStack,
  Icon,
  Text,
  TextInput,
  TreeList,
  VStack,
  type TreeListItemData,
} from "@astryxdesign/core";
import {
  ArrowDownTrayIcon,
  ArrowLeftIcon,
  DocumentTextIcon,
  FolderIcon,
} from "@heroicons/react/24/outline";
import { inferCodeLanguage } from "@/shared/codeLanguage";
import { errMsg, smIcon } from "@/shared/ui";
import { workspaceApi } from "../api";
import { useWorkspaceStore } from "../store";
import type { FilePreview, TreeNode } from "../types";

function mergeChildren(nodes: TreeNode[], targetPath: string, children: TreeNode[]): TreeNode[] {
  return nodes.map((node) =>
    node.path === targetPath
      ? { ...node, children }
      : node.children.length > 0 && targetPath.startsWith(`${node.path}/`)
        ? { ...node, children: mergeChildren(node.children, targetPath, children) }
        : node,
  );
}

function filterTree(nodes: TreeNode[], query: string): TreeNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;
  return nodes.flatMap((node) => {
    if (node.is_dir) {
      const children = filterTree(node.children, q);
      return node.name.toLowerCase().includes(q) || children.length > 0
        ? [{ ...node, children }]
        : [];
    }
    return node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q)
      ? [node]
      : [];
  });
}

export function FileExplorerDrawer() {
  const workspacePath = useWorkspaceStore((s) => s.workspacePath);
  const workspaceInfo = useWorkspaceStore((s) => s.workspaceInfo);
  const treeRevision = useWorkspaceStore((s) => s.treeRevision);

  const [nodes, setNodes] = useState<TreeNode[]>([]);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set());
  const [treeEpoch, setTreeEpoch] = useState(0);
  const [filterQuery, setFilterQuery] = useState("");
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadTree = useCallback(async () => {
    if (!workspacePath) return;
    setError(null);
    try {
      setNodes(await workspaceApi.getWorkspaceTree(workspacePath, "", 4));
      setTreeEpoch((n) => n + 1);
    } catch (err) {
      setError(errMsg(err, "Failed to load files"));
    }
  }, [workspacePath]);

  useEffect(() => {
    setPreview(null);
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
          setExpandedDirs((prev) => new Set(prev).add(node.path));
          setTreeEpoch((n) => n + 1);
        }
      } catch (err) {
        setError(errMsg(err, "Failed to load folder"));
      }
    },
    [workspacePath],
  );

  const handleOpenFile = useCallback(
    async (node: TreeNode) => {
      try {
        setPreview(await workspaceApi.getWorkspaceFile(workspacePath, node.path));
      } catch (err) {
        setError(errMsg(err, "Failed to read file"));
      }
    },
    [workspacePath],
  );

  const handleDownloadFile = useCallback(
    async (relPath: string) => {
      if (!workspacePath) return;
      setError(null);
      try {
        await workspaceApi.downloadWorkspaceFile(workspacePath, relPath);
      } catch (err) {
        setError(errMsg(err, "Failed to download file"));
      }
    },
    [workspacePath],
  );

  if (preview) {
    return (
      <VStack gap={3} padding={3}>
        <HStack hAlign="between" vAlign="center" gap={2}>
          <Button
            label="Back to Files"
            size="sm"
            variant="ghost"
            icon={smIcon(ArrowLeftIcon)}
            onClick={() => setPreview(null)}
          />
          <Text type="supporting" color="secondary">
            {preview.path}
          </Text>
        </HStack>
        <CodeBlock
          title={preview.path}
          code={preview.is_binary ? "[Binary file omitted]" : preview.content}
          language={preview.is_binary ? "plaintext" : inferCodeLanguage(preview.path)}
          hasLineNumbers
          maxHeight={640}
          width="100%"
        />
      </VStack>
    );
  }

  const isFiltering = filterQuery.trim().length > 0;
  const toTreeItems = (list: TreeNode[]): TreeListItemData[] =>
    list.map((node) =>
      node.is_dir
        ? {
            id: node.path,
            label: node.name,
            isExpanded: isFiltering || expandedDirs.has(node.path),
            startContent: <Icon icon={FolderIcon} size="sm" color="accent" />,
            children: node.children.length > 0 ? toTreeItems(node.children) : undefined,
            onClick: node.children.length > 0 ? undefined : () => void handleLoadDeepFolder(node),
          }
        : {
            id: node.path,
            label: (
              <ContextMenu
                size="sm"
                label={`File actions for ${node.name}`}
                items={[
                  {
                    label: "Download",
                    icon: smIcon(ArrowDownTrayIcon),
                    onClick: () => void handleDownloadFile(node.path),
                  },
                ]}
              >
                {node.name}
              </ContextMenu>
            ),
            startContent: <Icon icon={DocumentTextIcon} size="sm" color="secondary" />,
            onClick: () => void handleOpenFile(node),
          },
    );

  const treeItems = toTreeItems(filterTree(nodes, filterQuery));

  return (
    <VStack gap={3} padding={3}>
      <HStack hAlign="between" vAlign="center">
        <Text type="label" weight="semibold">
          {workspaceInfo?.name ? `${workspaceInfo.name} Files` : "Workspace Files"}
        </Text>
        <Button label="Refresh" size="sm" variant="ghost" onClick={() => void loadTree()} />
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
      {error && (
        <Text type="supporting" color="secondary">
          {error}
        </Text>
      )}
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
  );
}
