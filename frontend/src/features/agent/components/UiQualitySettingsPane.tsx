import { useEffect, useState } from "react";
import {
  Badge,
  Banner,
  Card,
  HStack,
  SegmentedControl,
  SegmentedControlItem,
  Switch,
  Text,
  VStack,
} from "@astryxdesign/core";
import { formatErrorMessage } from "@/shared/errors";
import { useUiQualityStore } from "../uiQualityStore";
import type { UiQualityMode } from "../uiQualityTypes";

export interface UiQualitySettingsPaneProps {
  isActive: boolean;
  workspacePath: string;
  projectId?: string | null;
}

const MODE_SUMMARIES: Record<UiQualityMode, string> = {
  off: "Disabled. Agent edits to JSX/TSX/CSS files will not invoke Systomic checks.",
  balanced:
    "Balanced (19 rules): catches concentric-radius, focus-visible, hit-slop, input-font-size, hardcoded colors/spacing, animation limits, and component part contracts without noisy Temporal checks.",
  strict:
    "Strict (all 25 rules): enforces every Systomic Oxlint + Stylelint rule including animated icon/text swaps, skeleton states, and Temporal API preferences.",
};

export function UiQualitySettingsPane({
  isActive,
  workspacePath,
  projectId,
}: UiQualitySettingsPaneProps) {
  const stateByProject = useUiQualityStore((s) => s.stateByProject);
  const refreshState = useUiQualityStore((s) => s.refreshState);
  const updateProjectPolicy = useUiQualityStore((s) => s.updateProjectPolicy);

  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const pid = projectId || undefined;
  const wsPath = workspacePath || undefined;
  const key = pid ?? "__default";
  const current = stateByProject[key];
  const mode: UiQualityMode = current?.mode ?? "off";
  const autoFix = current?.auto_fix ?? true;

  useEffect(() => {
    if (isActive) {
      setError(null);
      setNotice(null);
      void refreshState(pid, wsPath);
    }
  }, [isActive, pid, wsPath, refreshState]);

  const applyPolicy = async (nextMode: UiQualityMode, nextAutoFix: boolean) => {
    if (!pid || isSaving) return;
    setIsSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await updateProjectPolicy(pid, nextMode, nextAutoFix);
      setNotice(
        updated.mode === "off"
          ? "UI Quality Guard disabled for this project."
          : `Saved UI Quality Guard (${updated.mode}, auto-fix ${updated.auto_fix ? "on" : "off"}).`,
      );
    } catch (err) {
      setError(formatErrorMessage(err, "Failed to update UI Quality settings"));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <VStack gap={3} width="100%">
      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
        <HStack gap={1.5} vAlign="center" wrap="wrap">
          {current?.sidecar_available ? (
            <Badge
              label={`Systomic v${current.systomic_version ?? "0.4.0"} ready`}
              variant="success"
            />
          ) : (
            <Badge label="Sidecar missing" variant="warning" />
          )}
          {current?.target_has_custom_config && (
            <Badge label="Repo config detected" variant="info" />
          )}
        </HStack>
        <Text type="supporting" color="secondary">
          Per-project Oxlint + Stylelint guard
        </Text>
      </HStack>

      {current && !current.sidecar_available && (
        <Banner
          status="warning"
          title="Isolated Systomic sidecar is not installed."
          collapsible={false}
        >
          {current.setup_hint
            ? `Run \`${current.setup_hint}\` inside the Anvil repository root to enable automatic UI quality checks.`
            : "Install tools/ui-lint dependencies to enable automatic UI quality checks."}
        </Banner>
      )}

      {error && <Banner status="error" title={error} />}
      {notice && <Banner status="success" title={notice} />}

      <Card padding={3}>
        <VStack gap={3} width="100%">
          <VStack gap={1} width="100%">
            <Text type="label" weight="semibold">
              Guard Preset
            </Text>
            <Text type="supporting" color="secondary">
              Applies to web UI edits in Plan (after approval) and Auto modes.
            </Text>
            <SegmentedControl
              label="UI Quality preset"
              size="sm"
              value={mode}
              isDisabled={!pid || isSaving}
              onChange={(val) => void applyPolicy(val as UiQualityMode, autoFix)}
            >
              <SegmentedControlItem value="off" label="Off" />
              <SegmentedControlItem value="balanced" label="Balanced" />
              <SegmentedControlItem value="strict" label="Strict" />
            </SegmentedControl>
          </VStack>

          <Text type="supporting" color="secondary">
            {MODE_SUMMARIES[mode]}
          </Text>

          <Switch
            label="Auto-fix safe violations (--fix)"
            description="Automatically applies safe Oxlint/Stylelint fixes right after file writes and feeds remaining violations to the agent (max 2 turn-end correction rounds)."
            value={autoFix}
            isDisabled={!pid || mode === "off" || isSaving}
            onChange={(checked) => void applyPolicy(mode, checked)}
          />
        </VStack>
      </Card>
    </VStack>
  );
}
