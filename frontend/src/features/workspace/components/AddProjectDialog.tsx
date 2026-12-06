import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
  Banner,
  Button,
  HStack,
  List,
  ListItem,
  StackItem,
  Text,
  TextInput,
  VStack,
} from "@astryxdesign/core";
import { Icon } from "@astryxdesign/core/Icon";
import { ArrowUpIcon, FolderIcon, FolderPlusIcon } from "@heroicons/react/24/outline";
import { ApiError } from "@/shared/http";
import { formatErrorMessage } from "@/shared/errors";
import { ModalFrame, renderCompactIcon } from "@/shared/ui";
import { workspaceApi } from "../api";
import type { DirectoryBrowseResponse } from "../types";
import { useProjectsStore } from "../projectsStore";

interface SplitPath {
  parentPath: string;
  name: string;
  fullPath: string;
}

const normalizePath = (raw: string) => {
  const t = raw.trim();
  return t === "/" ? "/" : t.replace(/\/+$/, "");
};

const isInvalidSegment = (name: string) =>
  !name || name === "." || name === ".." || name.includes("/") || name.includes("\\");

function splitParentAndChild(raw: string): SplitPath | null {
  const normalized = normalizePath(raw);
  const idx = normalized && normalized !== "/" ? normalized.lastIndexOf("/") : -1;
  if (idx < 0) return null;
  const name = normalized.slice(idx + 1).trim();
  return isInvalidSegment(name)
    ? null
    : { parentPath: idx === 0 ? "/" : normalized.slice(0, idx), name, fullPath: normalized };
}

export interface AddProjectDialogProps {
  isOpen: boolean;
  workspacePath: string;
  onClose: () => void;
  onSelectProject: (projectId: string) => Promise<void>;
  onAddProject: (path: string) => Promise<void>;
}

export function AddProjectDialog({
  isOpen,
  workspacePath,
  onClose,
  onSelectProject,
  onAddProject,
}: AddProjectDialogProps) {
  const projects = useProjectsStore((s) => s.projects);
  const [pathInput, setPathInput] = useState("");
  const [browseData, setBrowseData] = useState<DirectoryBrowseResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missingTarget, setMissingTarget] = useState<SplitPath | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [busyOp, setBusyOp] = useState<"submit" | "mkdir" | null>(null);
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [folderError, setFolderError] = useState<string | null>(null);

  const resetCreator = useCallback(() => {
    setIsCreatingFolder(false);
    setNewFolderName("");
    setFolderError(null);
  }, []);

  const captureMissing = (err: unknown, target?: string): boolean => {
    if (err instanceof ApiError && err.code === "INVALID_WORKSPACE" && target) {
      const split = splitParentAndChild(target);
      if (split) {
        setMissingTarget(split);
        return true;
      }
    }
    return false;
  };

  const loadDirectory = useCallback(
    async (targetPath?: string) => {
      setIsLoading(true);
      setError(null);
      setMissingTarget(null);
      resetCreator();
      try {
        const data = await workspaceApi.browseDirectories(targetPath);
        setBrowseData(data);
        setPathInput(data.current_path);
      } catch (err) {
        if (!captureMissing(err, targetPath)) {
          setError(formatErrorMessage(err, "Unable to browse directory"));
        }
      } finally {
        setIsLoading(false);
      }
    },
    [resetCreator],
  );

  useEffect(() => {
    if (isOpen) {
      void loadDirectory(splitParentAndChild(workspacePath)?.parentPath);
    } else {
      resetCreator();
      setMissingTarget(null);
      setError(null);
    }
  }, [isOpen, workspacePath, loadDirectory, resetCreator]);

  const registeredPaths = useMemo(
    () => new Set(projects.map((p) => normalizePath(p.path))),
    [projects],
  );
  const effectiveTarget = normalizePath(pathInput || browseData?.current_path || "");
  const existingProject = useMemo(
    () => projects.find((p) => normalizePath(p.path) === effectiveTarget) ?? null,
    [projects, effectiveTarget],
  );

  const runOp = async (
    op: "submit" | "mkdir",
    onCatch: (err: unknown) => void,
    fn: () => Promise<void>,
  ) => {
    setBusyOp(op);
    setError(null);
    try {
      await fn();
    } catch (err) {
      onCatch(err);
    } finally {
      setBusyOp(null);
    }
  };

  const createAndOpenFolder = (parentPath: string, name: string, onFail: (msg: string) => void) =>
    runOp(
      "mkdir",
      (err) => onFail(formatErrorMessage(err, "Unable to create folder")),
      async () => {
        setFolderError(null);
        const created = await workspaceApi.createDirectory(parentPath, name);
        resetCreator();
        setMissingTarget(null);
        await loadDirectory(created.path);
      },
    );

  const handleCreateFolder = async () => {
    if (!browseData) return;
    const trimmed = newFolderName.trim();
    if (!trimmed) return setFolderError("Enter a folder name.");
    if (isInvalidSegment(trimmed)) {
      return setFolderError("Folder name cannot contain path separators or '..'.");
    }
    await createAndOpenFolder(browseData.current_path, trimmed, setFolderError);
  };

  const handleConfirm = () => {
    const target = pathInput.trim() || browseData?.current_path || "";
    if (!target) return;
    setMissingTarget(null);
    void runOp(
      "submit",
      (err) => {
        if (!captureMissing(err, target)) setError(formatErrorMessage(err, "Unable to add project"));
      },
      async () => {
        if (existingProject) await onSelectProject(existingProject.id);
        else await onAddProject(target);
        onClose();
      },
    );
  };

  const handleOpenPath = () => {
    if (pathInput.trim()) void loadDirectory(pathInput.trim());
  };

  return (
    <ModalFrame
      isOpen={isOpen}
      onClose={onClose}
      width={600}
      title="Add Project"
      subtitle="Paste a local folder path, browse directories, or create a new folder."
      footer={
        <HStack hAlign="end" gap={2} width="100%">
          <Button label="Cancel" variant="secondary" onClick={onClose} />
          <Button
            label={existingProject ? "Open Existing Project" : "Add Project"}
            variant="primary"
            isLoading={busyOp === "submit"}
            isDisabled={!pathInput.trim()}
            onClick={handleConfirm}
          />
        </HStack>
      }
    >
      <VStack gap={3}>
        <HStack gap={2} vAlign="end" width="100%">
          <StackItem size="fill">
            <TextInput
              label="Folder path"
              width="100%"
              value={pathInput}
              hasAutoFocus
              onChange={(val) => {
                setPathInput(val);
                if (missingTarget) setMissingTarget(null);
              }}
              onEnter={handleOpenPath}
              placeholder="/path/to/repository"
            />
          </StackItem>
          <StackItem size="static">
            <Button
              label="Open"
              variant="secondary"
              size="md"
              isLoading={isLoading}
              onClick={handleOpenPath}
            />
          </StackItem>
        </HStack>
        {browseData && (
          <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
            <HStack gap={2} vAlign="center">
              <Button
                label="Up"
                variant="ghost"
                size="sm"
                icon={renderCompactIcon(ArrowUpIcon)}
                isDisabled={!browseData.parent_path || isLoading}
                onClick={() => {
                  if (browseData.parent_path) void loadDirectory(browseData.parent_path);
                }}
              />
              <Text type="supporting" color="secondary">
                {browseData.current_path}
              </Text>
            </HStack>
            <HStack gap={2} vAlign="center">
              {existingProject && <Badge label="Already added" variant="warning" />}
              {browseData.is_git_repo && (
                <Badge label={`git: ${browseData.branch || "repo"}`} variant="info" />
              )}
              <Button
                label="New Folder"
                variant="secondary"
                size="sm"
                icon={renderCompactIcon(FolderPlusIcon)}
                isDisabled={isLoading || isCreatingFolder}
                onClick={() => {
                  setError(null);
                  setFolderError(null);
                  setIsCreatingFolder(true);
                }}
              />
            </HStack>
          </HStack>
        )}
        {isCreatingFolder && browseData && (
          <HStack gap={2} vAlign="start" width="100%">
            <StackItem size="fill">
              <TextInput
                label="New folder name"
                isLabelHidden
                width="100%"
                size="sm"
                value={newFolderName}
                onChange={(val) => {
                  setNewFolderName(val);
                  if (folderError) setFolderError(null);
                }}
                onEnter={() => void handleCreateFolder()}
                placeholder="new-project-folder"
                hasAutoFocus
                autoComplete="off"
                hasSpellCheck={false}
                status={folderError ? { type: "error", message: folderError } : undefined}
                statusVariant="detached"
              />
            </StackItem>
            <StackItem size="static">
              <Button
                label="Create"
                variant="primary"
                size="sm"
                isLoading={busyOp === "mkdir"}
                onClick={() => void handleCreateFolder()}
              />
            </StackItem>
            <StackItem size="static">
              <Button
                label="Cancel"
                variant="ghost"
                size="sm"
                isDisabled={busyOp === "mkdir"}
                onClick={resetCreator}
              />
            </StackItem>
          </HStack>
        )}
        {missingTarget && (
          <Banner
            status="warning"
            collapsible={false}
            title={`Folder "${missingTarget.name}" does not exist yet.`}
            description={`Create it inside ${missingTarget.parentPath} and select it as the project path.`}
            endContent={
              <Button
                label="Create Folder"
                variant="secondary"
                size="sm"
                icon={renderCompactIcon(FolderPlusIcon)}
                isLoading={busyOp === "mkdir"}
                onClick={() =>
                  void createAndOpenFolder(missingTarget.parentPath, missingTarget.name, setError)
                }
              />
            }
          />
        )}
        {error && <Banner status="error" collapsible={false} title={error} />}
        <VStack height={240} isScrollable>
          {browseData && browseData.directories.length > 0 ? (
            <List density="compact" hasDividers={false}>
              {browseData.directories.map((dir) => {
                const isAdded = registeredPaths.has(normalizePath(dir.path));
                return (
                  <ListItem
                    key={dir.path}
                    label={dir.name}
                    startContent={<Icon icon={FolderIcon} size="sm" color="accent" />}
                    endContent={
                      isAdded || dir.is_git_repo ? (
                        <HStack gap={1} vAlign="center">
                          {isAdded && <Badge label="Added" variant="neutral" />}
                          {dir.is_git_repo && <Badge label="git" variant="neutral" />}
                        </HStack>
                      ) : undefined
                    }
                    onClick={() => void loadDirectory(dir.path)}
                  />
                );
              })}
            </List>
          ) : (
            <Text type="supporting" color="secondary">
              {isLoading ? "Loading folders..." : "No subdirectories in this folder."}
            </Text>
          )}
        </VStack>
      </VStack>
    </ModalFrame>
  );
}
