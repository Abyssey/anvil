import { useState } from "react";
import {
  Badge,
  Button,
  Card,
  CheckboxInput,
  EmptyState,
  HStack,
  Icon,
  SegmentedControl,
  SegmentedControlItem,
  Spinner,
  StackItem,
  Text,
  TextInput,
  VStack,
} from "@astryxdesign/core";
import { ArrowDownTrayIcon, EyeIcon, GlobeAltIcon, MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import { formatErrorMessage } from "@/shared/errors";
import { renderCompactIcon } from "@/shared/ui";
import { skillsApi } from "../api";
import type {
  GitHubBatchInstallResponse,
  GitHubDiscoveredSkill,
  GitHubInspectResponse,
} from "../types";

export interface SkillGitHubPaneProps {
  workspacePath: string;
  targetScope: "global" | "workspace";
  installedInScope: ReadonlySet<string>;
  onScopeChange: (scope: "global" | "workspace") => void;
  onPreviewSkill: (skill: GitHubDiscoveredSkill, sourceUrl: string, source: string) => void;
  onInstalled: (res: GitHubBatchInstallResponse) => Promise<void>;
  onError: (message: string | null) => void;
}

export function SkillGitHubPane({
  workspacePath,
  targetScope,
  installedInScope,
  onScopeChange,
  onPreviewSkill,
  onInstalled,
  onError,
}: SkillGitHubPaneProps) {
  const [urlInput, setUrlInput] = useState("");
  const [inspectedUrl, setInspectedUrl] = useState("");
  const [inspectResult, setInspectResult] = useState<GitHubInspectResponse | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isInspecting, setIsInspecting] = useState(false);
  const [isInstalling, setIsInstalling] = useState(false);

  const handleInspect = async () => {
    const cleaned = urlInput.trim();
    if (!cleaned || isInspecting) return;
    setIsInspecting(true);
    onError(null);
    try {
      const res = await skillsApi.inspectGitHubSkills(cleaned);
      setInspectedUrl(cleaned);
      setInspectResult(res);
      setSelectedIds(res.skills.map((s) => s.skill_id));
    } catch (err) {
      setInspectResult(null);
      setSelectedIds([]);
      onError(formatErrorMessage(err, "Failed to inspect GitHub URL"));
    } finally {
      setIsInspecting(false);
    }
  };

  const toggleSelection = (skillId: string, checked: boolean) => {
    setSelectedIds((prev) =>
      checked ? (prev.includes(skillId) ? prev : [...prev, skillId]) : prev.filter((x) => x !== skillId),
    );
  };

  const handleInstallSelected = async () => {
    if (!inspectResult || selectedIds.length === 0 || isInstalling) return;
    setIsInstalling(true);
    onError(null);
    try {
      const res = await skillsApi.installGitHubSkills({
        url: inspectedUrl,
        skill_ids: selectedIds,
        scope: targetScope,
        workspace_path: targetScope === "workspace" ? workspacePath : null,
        overwrite: true,
      });
      await onInstalled(res);
    } catch (err) {
      onError(formatErrorMessage(err, "Failed to install skills from GitHub"));
    } finally {
      setIsInstalling(false);
    }
  };

  const skills = inspectResult?.skills ?? [];
  const allSelected = skills.length > 0 && selectedIds.length === skills.length;

  return (
    <VStack gap={3} width="100%">
      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
        <Text type="supporting" color="secondary">
          Paste any public GitHub repository, folder, branch, or raw SKILL.md URL.
        </Text>
        <SegmentedControl
          label="GitHub install scope"
          size="sm"
          value={targetScope}
          onChange={(v) => onScopeChange(v as "global" | "workspace")}
        >
          <SegmentedControlItem value="global" label="Global" />
          <SegmentedControlItem value="workspace" label="This Project" isDisabled={!workspacePath} />
        </SegmentedControl>
      </HStack>

      <HStack gap={2} vAlign="end" width="100%">
        <StackItem size="fill">
          <TextInput
            label="GitHub URL"
            width="100%"
            value={urlInput}
            onChange={setUrlInput}
            onEnter={() => void handleInspect()}
            placeholder="https://github.com/owner/repo or .../tree/main/skills/my-skill"
            startIcon={renderCompactIcon(GlobeAltIcon)}
            hasClear
          />
        </StackItem>
        <StackItem size="static">
          <Button
            label="Inspect"
            variant="primary"
            size="md"
            icon={renderCompactIcon(MagnifyingGlassIcon)}
            isLoading={isInspecting}
            isDisabled={!urlInput.trim() || isInstalling}
            onClick={() => void handleInspect()}
          />
        </StackItem>
      </HStack>

      {isInspecting && !inspectResult ? (
        <HStack gap={2} vAlign="center" hAlign="center" padding={4} width="100%">
          <Spinner size="sm" shade="subtle" />
          <Text type="supporting" color="secondary">
            Scanning GitHub repository for SKILL.md packages...
          </Text>
        </HStack>
      ) : inspectResult ? (
        <VStack gap={2} width="100%">
          <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
            <HStack gap={1.5} vAlign="center" wrap="wrap">
              <Text type="label" weight="semibold">
                {inspectResult.source}
              </Text>
              {inspectResult.ref && <Badge label={inspectResult.ref} variant="neutral" />}
              {inspectResult.subpath && <Badge label={inspectResult.subpath} variant="info" />}
              <Badge
                label={`${skills.length} ${skills.length === 1 ? "skill" : "skills"}`}
                variant="neutral"
              />
            </HStack>
            {skills.length > 1 && (
              <Button
                label={allSelected ? "Clear Selection" : "Select All"}
                variant="ghost"
                size="sm"
                onClick={() => setSelectedIds(allSelected ? [] : skills.map((s) => s.skill_id))}
              />
            )}
          </HStack>

          <VStack gap={2} height={210} isScrollable width="100%">
            {skills.map((skill) => {
              const isSelected = selectedIds.includes(skill.skill_id);
              const isInstalled =
                installedInScope.has(skill.name) || installedInScope.has(skill.skill_id);
              return (
                <Card key={`${skill.path}:${skill.skill_id}`} padding={3}>
                  <HStack hAlign="between" vAlign="center" gap={2} width="100%">
                    <StackItem size="fill">
                      <CheckboxInput
                        label={skill.name}
                        description={skill.description}
                        value={isSelected}
                        isDisabled={isInstalling}
                        onChange={(checked) => toggleSelection(skill.skill_id, checked)}
                      />
                    </StackItem>
                    <StackItem size="static">
                      <HStack gap={1.5} vAlign="center">
                        {skill.path && skill.path !== "." && (
                          <Badge label={skill.path} variant="neutral" />
                        )}
                        {isInstalled && <Badge label="Installed" variant="success" />}
                        <Button
                          label="Preview"
                          variant="ghost"
                          size="sm"
                          icon={renderCompactIcon(EyeIcon)}
                          onClick={() => onPreviewSkill(skill, inspectedUrl, inspectResult.source)}
                        />
                      </HStack>
                    </StackItem>
                  </HStack>
                </Card>
              );
            })}
          </VStack>

          <HStack hAlign="end" vAlign="center" gap={2} width="100%">
            <Button
              label={
                selectedIds.length === 1
                  ? `Install "${skills.find((s) => s.skill_id === selectedIds[0])?.name ?? selectedIds[0]}"`
                  : `Install Selected (${selectedIds.length})`
              }
              variant="primary"
              icon={renderCompactIcon(ArrowDownTrayIcon)}
              isLoading={isInstalling}
              isDisabled={selectedIds.length === 0 || isInspecting}
              onClick={() => void handleInstallSelected()}
            />
          </HStack>
        </VStack>
      ) : (
        <EmptyState
          isCompact
          icon={<Icon icon={GlobeAltIcon} size="md" color="secondary" />}
          title="Install directly from GitHub"
          description="Supports repository URLs, branch/tag /tree/ folders, /blob/.../SKILL.md, raw.githubusercontent.com links, and owner/repo shorthands without needing skills.sh."
        />
      )}
    </VStack>
  );
}
