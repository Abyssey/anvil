import { useEffect, useState } from "react";
import { Banner, Button, CheckboxInput, HStack, Text, VStack } from "@astryxdesign/core";
import { formatErrorMessage } from "@/shared/errors";
import { ModalFrame } from "@/shared/ui";
import type { Project } from "../projectTypes";

export interface DeleteProjectDialogProps {
  project: Project | null;
  sessionCount: number;
  onClose: () => void;
  onConfirm: (deleteWorkspace: boolean) => Promise<void>;
}

export function DeleteProjectDialog({
  project,
  sessionCount,
  onClose,
  onConfirm,
}: DeleteProjectDialogProps) {
  const [deleteWorkspace, setDeleteWorkspace] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDeleteWorkspace(false);
    setIsBusy(false);
    setError(null);
  }, [project?.id]);

  const handleClose = () => {
    if (!isBusy) onClose();
  };

  const handleConfirm = async () => {
    if (!project || isBusy) return;
    setIsBusy(true);
    setError(null);
    try {
      await onConfirm(deleteWorkspace);
      onClose();
    } catch (err) {
      setError(formatErrorMessage(err, "Failed to remove project"));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <ModalFrame
      isOpen={project !== null}
      onClose={handleClose}
      purpose="form"
      width={460}
      title={project ? `Remove project "${project.name}"?` : "Remove project"}
      footer={
        <HStack hAlign="end" gap={2} width="100%">
          <Button label="Cancel" variant="secondary" isDisabled={isBusy} onClick={handleClose} />
          <Button
            label={deleteWorkspace ? "Delete Project & Folder" : "Remove Project"}
            variant="destructive"
            isLoading={isBusy}
            onClick={() => void handleConfirm()}
          />
        </HStack>
      }
    >
      {project && (
        <VStack gap={3} width="100%">
          <Text type="body" size="sm" color="secondary">
            This removes &quot;{project.name}&quot; along with {sessionCount}{" "}
            {sessionCount === 1 ? "session" : "sessions"} and its project memory.
          </Text>
          <CheckboxInput
            label="Also permanently delete the project folder from disk"
            description={project.path}
            value={deleteWorkspace}
            onChange={(checked) => {
              setDeleteWorkspace(checked);
              setError(null);
            }}
            isDisabled={isBusy}
          />
          {deleteWorkspace && (
            <Banner
              status="warning"
              collapsible={false}
              title="Permanent deletion"
              description={`The folder "${project.path}" and all files inside it will be permanently deleted from disk.`}
            />
          )}
          {error && <Banner status="error" collapsible={false} title={error} />}
        </VStack>
      )}
    </ModalFrame>
  );
}
