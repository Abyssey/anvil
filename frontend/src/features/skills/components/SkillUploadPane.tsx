import { useState } from "react";
import {
  Button,
  FileInput,
  HStack,
  SegmentedControl,
  SegmentedControlItem,
  Text,
  TextInput,
  VStack,
} from "@astryxdesign/core";
import { ArrowUpTrayIcon } from "@heroicons/react/24/outline";
import { ApiError } from "@/shared/http";
import { formatErrorMessage } from "@/shared/errors";
import { ConfirmAlert, renderCompactIcon } from "@/shared/ui";
import { skillsApi } from "../api";
import type { InstalledSkill } from "../types";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export interface SkillUploadPaneProps {
  workspacePath: string;
  targetScope: "global" | "workspace";
  onScopeChange: (scope: "global" | "workspace") => void;
  onUploaded: (installed: InstalledSkill) => Promise<void>;
  onError: (msg: string | null) => void;
}

export function SkillUploadPane({
  workspacePath,
  targetScope,
  onScopeChange,
  onUploaded,
  onError,
}: SkillUploadPaneProps) {
  const [file, setFile] = useState<File | null>(null);
  const [skillIdHint, setSkillIdHint] = useState("");
  const [isUploading, setIsUploading] = useState(false);
  const [conflict, setConflict] = useState<{ name: string; scope: string } | null>(null);

  const performUpload = async (overwrite: boolean) => {
    if (!file || isUploading) return;
    setIsUploading(true);
    onError(null);
    try {
      const installed = await skillsApi.uploadSkill({
        file,
        scope: targetScope,
        workspacePath: targetScope === "workspace" ? workspacePath : undefined,
        overwrite,
        skillId: skillIdHint.trim() || undefined,
      });
      setFile(null);
      setSkillIdHint("");
      setConflict(null);
      await onUploaded(installed);
    } catch (err) {
      if (err instanceof ApiError && err.code === "SKILL_EXISTS" && !overwrite) {
        const name = typeof err.details?.name === "string" ? err.details.name : file.name;
        const scope = typeof err.details?.scope === "string" ? err.details.scope : targetScope;
        setConflict({ name, scope });
        return;
      }
      onError(formatErrorMessage(err, "Failed to upload skill package"));
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <>
      <VStack gap={3} width="100%">
        <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
          <Text type="supporting" color="secondary">
            Install offline from .zip, .skill archive, or a single SKILL.md file.
          </Text>
          <SegmentedControl
            label="Upload install scope"
            size="sm"
            value={targetScope}
            onChange={(v) => onScopeChange(v as "global" | "workspace")}
          >
            <SegmentedControlItem value="global" label="Global" />
            <SegmentedControlItem value="workspace" label="This Project" isDisabled={!workspacePath} />
          </SegmentedControl>
        </HStack>

        <FileInput
          mode="dropzone"
          label="Skill package (.zip, .skill, or SKILL.md)"
          accept=".zip,.skill,.md"
          maxSize={MAX_UPLOAD_BYTES}
          width="100%"
          value={file}
          isLoading={isUploading}
          placeholder="Drop .zip, .skill, or SKILL.md here or browse"
          onChange={(next) => {
            onError(null);
            setFile(Array.isArray(next) ? (next[0] ?? null) : next);
          }}
        />

        <TextInput
          label="Skill ID inside multi-skill archive"
          isOptional
          width="100%"
          value={skillIdHint}
          onChange={setSkillIdHint}
          placeholder="Leave blank for single-skill packages (or e.g. modern-web-guidance)"
        />

        <HStack hAlign="end" width="100%">
          <Button
            label="Upload & Install"
            variant="primary"
            size="sm"
            icon={renderCompactIcon(ArrowUpTrayIcon)}
            isLoading={isUploading}
            isDisabled={!file || (targetScope === "workspace" && !workspacePath)}
            onClick={() => void performUpload(false)}
          />
        </HStack>
      </VStack>

      <ConfirmAlert
        isOpen={conflict !== null}
        isBusy={isUploading}
        title={`Overwrite skill "${conflict?.name ?? ""}"?`}
        description={
          conflict
            ? `"${conflict.name}" already exists in ${conflict.scope} scope. Replace it with the uploaded package?`
            : ""
        }
        actionLabel="Overwrite"
        onCancel={() => setConflict(null)}
        onConfirm={() => void performUpload(true)}
      />
    </>
  );
}
