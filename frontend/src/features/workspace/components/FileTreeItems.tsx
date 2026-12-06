import { ContextMenu, Icon, type TreeListItemData } from "@astryxdesign/core";
import {
  ArrowDownTrayIcon,
  ArrowsRightLeftIcon,
  DocumentPlusIcon,
  DocumentTextIcon,
  FolderIcon,
  FolderPlusIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
import { renderCompactIcon } from "@/shared/ui";
import type { TreeNode } from "../types";
import type { CreateTarget, DeleteTarget, MoveTarget } from "./FileEntryDialogs";

export function mergeChildren(nodes: TreeNode[], targetPath: string, children: TreeNode[]): TreeNode[] {
  return nodes.map((node) =>
    node.path === targetPath
      ? { ...node, children }
      : node.children.length > 0 && targetPath.startsWith(`${node.path}/`)
        ? { ...node, children: mergeChildren(node.children, targetPath, children) }
        : node,
  );
}

export function filterTree(nodes: TreeNode[], query: string): TreeNode[] {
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

export interface WorkspaceTreeItemHandlers {
  isFiltering: boolean;
  expandedDirs: ReadonlySet<string>;
  onLoadDeepFolder: (node: TreeNode) => void;
  onOpenFile: (relPath: string) => void;
  onDownloadFile: (relPath: string) => void;
  onRequestCreate: (target: NonNullable<CreateTarget>) => void;
  onRequestMove: (target: NonNullable<MoveTarget>) => void;
  onRequestDelete: (target: NonNullable<DeleteTarget>) => void;
}

export function ancestorDirectoryPaths(relPath: string): string[] {
  const parts = relPath.split("/").filter(Boolean);
  const dirs: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    dirs.push(parts.slice(0, i + 1).join("/"));
  }
  return dirs;
}

export function buildWorkspaceTreeItems(
  list: TreeNode[],
  handlers: WorkspaceTreeItemHandlers,
): TreeListItemData[] {
  return list.map((node) =>
    node.is_dir
      ? {
          id: node.path,
          label: (
            <ContextMenu
              size="sm"
              triggerAs="span"
              label={`Folder actions for ${node.name}`}
              items={[
                {
                  label: "New File Here",
                  icon: renderCompactIcon(DocumentPlusIcon),
                  onClick: () => handlers.onRequestCreate({ kind: "file", prefix: node.path }),
                },
                {
                  label: "New Folder Here",
                  icon: renderCompactIcon(FolderPlusIcon),
                  onClick: () => handlers.onRequestCreate({ kind: "folder", prefix: node.path }),
                },
                {
                  label: "Rename / Move",
                  icon: renderCompactIcon(ArrowsRightLeftIcon),
                  onClick: () => handlers.onRequestMove({ path: node.path, isDir: true }),
                },
                {
                  label: "Delete Folder",
                  icon: renderCompactIcon(TrashIcon),
                  onClick: () => handlers.onRequestDelete({ path: node.path, isDir: true }),
                },
              ]}
            >
              {node.name}
            </ContextMenu>
          ),
          isExpanded: handlers.isFiltering || handlers.expandedDirs.has(node.path),
          startContent: <Icon icon={FolderIcon} size="sm" color="accent" />,
          children: node.children.length > 0 ? buildWorkspaceTreeItems(node.children, handlers) : undefined,
          onClick: node.children.length > 0 ? undefined : () => handlers.onLoadDeepFolder(node),
        }
      : {
          id: node.path,
          label: (
            <ContextMenu
              size="sm"
              triggerAs="span"
              label={`File actions for ${node.name}`}
              items={[
                {
                  label: "Open / Edit",
                  icon: renderCompactIcon(DocumentTextIcon),
                  onClick: () => handlers.onOpenFile(node.path),
                },
                {
                  label: "Rename / Move",
                  icon: renderCompactIcon(ArrowsRightLeftIcon),
                  onClick: () => handlers.onRequestMove({ path: node.path, isDir: false }),
                },
                {
                  label: "Download",
                  icon: renderCompactIcon(ArrowDownTrayIcon),
                  onClick: () => handlers.onDownloadFile(node.path),
                },
                {
                  label: "Delete",
                  icon: renderCompactIcon(TrashIcon),
                  onClick: () => handlers.onRequestDelete({ path: node.path, isDir: false }),
                },
              ]}
            >
              {node.name}
            </ContextMenu>
          ),
          startContent: <Icon icon={DocumentTextIcon} size="sm" color="secondary" />,
          onClick: () => handlers.onOpenFile(node.path),
        },
  );
}
