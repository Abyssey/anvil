import { useEffect, useMemo, useState } from "react";
import { Badge, Banner, Button, HStack, Text, TextArea, VStack } from "@astryxdesign/core";
import { TrashIcon } from "@heroicons/react/24/outline";
import { formatErrorMessage } from "@/shared/errors";
import { ConfirmAlert, ModalFrame, renderCompactIcon } from "@/shared/ui";
import { projectsApi } from "../projectsApi";
import { useProjectsStore } from "../projectsStore";
import type { ProjectMemory } from "../projectTypes";

const DEFAULT_MAX_BYTES = 32 * 1024;
const RECOMMENDED_MAX_LINES = 200;
const encoder = new TextEncoder();
const fmtBytes = (b: number) => (b >= 1024 ? `${(b / 1024).toFixed(1)} KB` : `${b} B`);

export interface ProjectMemoryDialogProps {
  isOpen: boolean;
  workspacePath: string;
  workspaceName?: string;
  onClose: () => void;
}

export function ProjectMemoryDialog({
  isOpen,
  workspacePath,
  workspaceName,
  onClose,
}: ProjectMemoryDialogProps) {
  const projects = useProjectsStore((s) => s.projects);
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const [memory, setMemory] = useState<ProjectMemory | null>(null);
  const [draft, setDraft] = useState("");
  const [busyOp, setBusyOp] = useState<"load" | "save" | "clear" | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const activeProject = useMemo(
    () =>
      projects.find((p) => p.id === activeProjectId) ??
      projects.find((p) => p.path === workspacePath) ??
      null,
    [projects, activeProjectId, workspacePath],
  );
  const projectId = activeProject?.id ?? activeProjectId;
  const projectName = activeProject?.name ?? workspaceName ?? "Active Project";
  const isLoading = busyOp === "load";

  useEffect(() => {
    setConfirmClear(false);
    setError(null);
    setNotice(null);
    if (!isOpen) return;
    if (!projectId) {
      setMemory(null);
      setDraft("");
      return;
    }
    let cancelled = false;
    setBusyOp("load");
    void (async () => {
      try {
        const res = await projectsApi.getProjectMemory(projectId);
        if (!cancelled) {
          setMemory(res);
          setDraft(res.content);
        }
      } catch (err) {
        if (!cancelled) setError(formatErrorMessage(err, "Failed to load project memory"));
      } finally {
        if (!cancelled) setBusyOp(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, projectId]);

  const maxBytes = memory?.max_bytes ?? DEFAULT_MAX_BYTES;
  const byteSize = useMemo(() => encoder.encode(draft).length, [draft]);
  const lineCount = useMemo(() => (draft ? draft.split(/\r?\n/).length : 0), [draft]);
  const isOverBytes = byteSize > maxBytes;
  const isDirty = draft !== (memory?.content ?? "");

  const runMutation = async (op: "save" | "clear", fallback: string, fn: () => Promise<void>) => {
    setBusyOp(op);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setError(formatErrorMessage(err, fallback));
    } finally {
      setBusyOp(null);
    }
  };

  const handleSave = () => {
    if (!projectId || isOverBytes) return;
    void runMutation("save", "Failed to save project memory", async () => {
      const saved = await projectsApi.updateProjectMemory(projectId, draft);
      setMemory(saved);
      setDraft(saved.content);
      setNotice("Project memory saved.");
    });
  };

  const handleConfirmClear = () => {
    if (!projectId) return;
    void runMutation("clear", "Failed to clear project memory", async () => {
      await projectsApi.clearProjectMemory(projectId);
      setMemory((prev) =>
        prev
          ? { ...prev, content: "", updated_at: null }
          : {
              project_id: projectId,
              content: "",
              updated_at: null,
              has_repo_agents_md: false,
              max_bytes: DEFAULT_MAX_BYTES,
            },
      );
      setDraft("");
      setConfirmClear(false);
      setNotice("Project memory cleared.");
    });
  };

  const status = isOverBytes
    ? {
        type: "error" as const,
        message: `Memory exceeds the ${fmtBytes(maxBytes)} limit (${fmtBytes(byteSize)}).`,
      }
    : lineCount > RECOMMENDED_MAX_LINES
      ? {
          type: "warning" as const,
          message: `Keep memory concise (recommended <= ${RECOMMENDED_MAX_LINES} lines; currently ${lineCount}).`,
        }
      : undefined;

  return (
    <>
      <ModalFrame
        isOpen={isOpen}
        onClose={onClose}
        width={620}
        title={`Project Memory · ${projectName}`}
        subtitle="Durable per-project instructions injected at /memories/project/AGENTS.md on every turn."
        footer={
          <HStack hAlign="between" vAlign="center" width="100%" gap={2}>
            <Button
              label="Clear Memory"
              variant="ghost"
              size="sm"
              icon={renderCompactIcon(TrashIcon)}
              isDisabled={!projectId || isLoading || (!draft && !memory?.content)}
              onClick={() => setConfirmClear(true)}
            />
            <HStack gap={2} vAlign="center">
              <Button label="Close" variant="secondary" onClick={onClose} />
              <Button
                label="Save"
                variant="primary"
                isLoading={busyOp === "save"}
                isDisabled={!projectId || isLoading || isOverBytes || !isDirty}
                onClick={handleSave}
              />
            </HStack>
          </HStack>
        }
      >
        <VStack gap={3}>
          <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
            <HStack gap={1.5} vAlign="center" wrap="wrap">
              <Badge label="Project-scoped" variant="info" />
              <Badge
                label={memory?.has_repo_agents_md ? "Repo AGENTS.md detected" : "No repo AGENTS.md"}
                variant={memory?.has_repo_agents_md ? "success" : "neutral"}
              />
            </HStack>
            <Text type="supporting" color="secondary">
              {`${fmtBytes(byteSize)} / ${fmtBytes(maxBytes)} · ${lineCount} lines`}
            </Text>
          </HStack>
          {error && <Banner status="error" title={error} />}
          {notice && <Banner status="success" title={notice} />}
          <TextArea
            label="Project memory (/memories/project/AGENTS.md)"
            description="Isolated to this project only. Keep concise (<= 200 lines, max 32 KB) and never store secrets."
            value={draft}
            onChange={setDraft}
            rows={12}
            width="100%"
            isLoading={isLoading}
            isDisabled={!projectId || isLoading}
            placeholder="# Project conventions, architecture notes, and recurring commands..."
            status={status}
            hasAutoFocus
          />
        </VStack>
      </ModalFrame>
      <ConfirmAlert
        isOpen={confirmClear}
        isBusy={busyOp === "clear"}
        title={`Clear project memory for "${projectName}"?`}
        description={
          "This permanently clears /memories/project/AGENTS.md for this project. " +
          "Your repository AGENTS.md file on disk will not be modified."
        }
        actionLabel="Clear Memory"
        onCancel={() => setConfirmClear(false)}
        onConfirm={handleConfirmClear}
      />
    </>
  );
}
