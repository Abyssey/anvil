import { useCallback, useEffect, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { TreeList, type TreeListItemData } from "@astryxdesign/core/TreeList";
import {
  ArrowLeftIcon,
  DocumentTextIcon,
  FolderIcon,
} from "@heroicons/react/24/outline";
import { apiClient } from "../../api/client";
import type { FilePreview, TreeNode } from "../../api/types";
import { useWorkspace } from "../../state/workspaceContext";
import { inferCodeLanguage } from "../../utils/codeLanguage";

function mergeChildrenAtPath(
  nodes: TreeNode[],
  targetPath: string,
  children: TreeNode[],
): TreeNode[] {
  return nodes.map((node) => {
    if (node.path === targetPath) {
      return { ...node, children };
    }
    if (node.children.length > 0 && targetPath.startsWith(`${node.path}/`)) {
      return { ...node, children: mergeChildrenAtPath(node.children, targetPath, children) };
    }
    return node;
  });
}

function filterTree(nodes: TreeNode[], query: string): TreeNode[] {
  const lowered = query.trim().toLowerCase();
  if (!lowered) return nodes;
  const matched: TreeNode[] = [];
  for (const node of nodes) {
    if (node.is_dir) {
      const childMatches = filterTree(node.children, lowered);
      if (node.name.toLowerCase().includes(lowered) || childMatches.length > 0) {
        matched.push({ ...node, children: childMatches });
      }
    } else if (
      node.name.toLowerCase().includes(lowered) ||
      node.path.toLowerCase().includes(lowered)
    ) {
      matched.push(node);
    }
  }
  return matched;
}

export function FileExplorerDrawer() {
  const { state } = useWorkspace();
  const [nodes, setNodes] = useState<TreeNode[]>([]);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set());
  const [treeEpoch, setTreeEpoch] = useState(0);
  const [filterQuery, setFilterQuery] = useState("");
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadTree = useCallback(async () => {
    if (!state.workspacePath) return;
    setError(null);
    try {
      const tree = await apiClient.getWorkspaceTree(state.workspacePath, "", 4);
      setNodes(tree);
      setTreeEpoch((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load files");
    }
  }, [state.workspacePath]);

  useEffect(() => {
    setPreview(null);
    setFilterQuery("");
    setExpandedDirs(new Set());
    void loadTree();
  }, [loadTree]);

  useEffect(() => {
    if (state.treeRevision > 0) {
      void loadTree();
    }
  }, [state.treeRevision, loadTree]);

  const handleLoadDeepFolder = useCallback(
    async (node: TreeNode) => {
      if (!state.workspacePath) return;
      try {
        const deeper = await apiClient.getWorkspaceTree(state.workspacePath, node.path, 3);
        if (deeper.length > 0) {
          setNodes((prev) => mergeChildrenAtPath(prev, node.path, deeper));
          setExpandedDirs((prev) => {
            const next = new Set(prev);
            next.add(node.path);
            return next;
          });
          setTreeEpoch((n) => n + 1);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load folder");
      }
    },
    [state.workspacePath],
  );

  const handleOpenFile = useCallback(
    async (node: TreeNode) => {
      try {
        const fileData = await apiClient.getWorkspaceFile(state.workspacePath, node.path);
        setPreview(fileData);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to read file");
      }
    },
    [state.workspacePath],
  );

  if (preview) {
    return (
      <VStack gap={3} padding={3}>
        <HStack hAlign="between" vAlign="center" gap={2}>
          <Button
            label="Back to Files"
            size="sm"
            variant="ghost"
            icon={<Icon icon={ArrowLeftIcon} size="sm" />}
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
  const filteredNodes = filterTree(nodes, filterQuery);

  const toTreeItems = (list: TreeNode[]): TreeListItemData[] =>
    list.map((node) => {
      if (node.is_dir) {
        const hasChildren = node.children.length > 0;
        return {
          id: node.path,
          label: node.name,
          isExpanded: isFiltering || expandedDirs.has(node.path),
          startContent: <Icon icon={FolderIcon} size="sm" color="accent" />,
          children: hasChildren ? toTreeItems(node.children) : undefined,
          onClick: hasChildren ? undefined : () => void handleLoadDeepFolder(node),
        };
      }
      return {
        id: node.path,
        label: node.name,
        startContent: <Icon icon={DocumentTextIcon} size="sm" color="secondary" />,
        onClick: () => void handleOpenFile(node),
      };
    });

  const treeItems = toTreeItems(filteredNodes);

  return (
    <VStack gap={3} padding={3}>
      <HStack hAlign="between" vAlign="center">
        <Text type="label" weight="semibold">
          {state.workspaceInfo?.name ? `${state.workspaceInfo.name} Files` : "Workspace Files"}
        </Text>
        <Button label="Refresh" size="sm" variant="ghost" onClick={() => void loadTree()} />
      </HStack>

      <TextInput
        label="Filter files"
        isLabelHidden
        width="100%"
        value={filterQuery}
        onChange={setFilterQuery}
        placeholder="Filter files..."
        hasClear
      />

      {error && (
        <Text type="supporting" color="secondary">
          {error}
        </Text>
      )}

      {treeItems.length > 0 ? (
        <TreeList
          key={isFiltering ? `filter:${filterQuery}` : `root:${state.workspacePath}:${treeEpoch}`}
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
