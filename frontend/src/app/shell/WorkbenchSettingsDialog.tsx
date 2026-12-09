import { Suspense, useId } from "react";
import { Button, HStack, Spinner, Tab, TabList, VStack } from "@astryxdesign/core";
import { ModalFrame } from "@/shared/ui";
import {
  LazyLlmSettingsPane,
  LazyMcpSettingsPane,
  LazyUiQualitySettingsPane,
  useMcpStore,
  useUiQualityStore,
} from "@/features/agent";
import { LazySkillsSettingsPane, useSkillsStore } from "@/features/skills";
import { LazyProjectMemoryPane } from "@/features/workspace";
import type { SettingsTab } from "@/app/workbenchUiStore";

export interface WorkbenchSettingsDialogProps {
  activeTab: SettingsTab | null;
  workspacePath: string;
  workspaceName?: string;
  projectId: string | null;
  onSelectTab: (tab: SettingsTab) => void;
  onClose: () => void;
  onLlmSaved: () => void;
}

export function WorkbenchSettingsDialog({
  activeTab,
  workspacePath,
  workspaceName,
  projectId,
  onSelectTab,
  onClose,
  onLlmSaved,
}: WorkbenchSettingsDialogProps) {
  const baseId = useId();
  const enabledSkillsCount = useSkillsStore((s) => s.installedSkills.filter((sk) => sk.enabled !== false).length);
  const enabledMcpCount = useMcpStore((s) => s.servers.filter((srv) => srv.enabled).length);
  const uiQualityMode = useUiQualityStore(
    (s) => s.stateByProject[projectId || "__default"]?.mode ?? "off",
  );
  const uiQualityLabel =
    uiQualityMode === "off" ? "UI Quality" : `UI Quality (${uiQualityMode})`;
  const currentTab: SettingsTab = activeTab ?? "llm";

  const paneFallback = (
    <VStack padding={6} hAlign="center" vAlign="center" width="100%">
      <Spinner size="sm" shade="subtle" />
    </VStack>
  );

  return (
    <ModalFrame
      isOpen={activeTab !== null}
      onClose={onClose}
      width={760}
      maxHeight="88dvh"
      title="Settings"
      isScrollable
      footer={
        currentTab !== "llm" ? (
          <HStack hAlign="end" width="100%">
            <Button label="Done" variant="secondary" onClick={onClose} />
          </HStack>
        ) : undefined
      }
    >
      <VStack gap={3} width="100%">
        <TabList
          role="tablist"
          value={currentTab}
          size="sm"
          hasDivider
          onChange={(val) => onSelectTab(val as SettingsTab)}
        >
          <Tab value="llm" panelId={`${baseId}-llm`} label="LLM" />
          <Tab
            value="skills"
            panelId={`${baseId}-skills`}
            label={enabledSkillsCount > 0 ? `Skills (${enabledSkillsCount})` : "Skills"}
          />
          <Tab
            value="mcp"
            panelId={`${baseId}-mcp`}
            label={enabledMcpCount > 0 ? `MCP (${enabledMcpCount})` : "MCP"}
          />
          <Tab value="memory" panelId={`${baseId}-memory`} label="Memory" />
          <Tab value="ui_quality" panelId={`${baseId}-ui-quality`} label={uiQualityLabel} />
        </TabList>
        <Suspense fallback={paneFallback}>
          {currentTab === "llm" ? (
            <VStack id={`${baseId}-llm`} role="tabpanel" width="100%">
              <LazyLlmSettingsPane isActive={activeTab === "llm"} onSaved={onLlmSaved} onDone={onClose} />
            </VStack>
          ) : currentTab === "skills" ? (
            <VStack id={`${baseId}-skills`} role="tabpanel" width="100%">
              <LazySkillsSettingsPane
                isActive={activeTab === "skills"}
                workspacePath={workspacePath}
                projectId={projectId}
              />
            </VStack>
          ) : currentTab === "mcp" ? (
            <VStack id={`${baseId}-mcp`} role="tabpanel" width="100%">
              <LazyMcpSettingsPane
                isActive={activeTab === "mcp"}
                workspacePath={workspacePath}
                projectId={projectId}
              />
            </VStack>
          ) : currentTab === "memory" ? (
            <VStack id={`${baseId}-memory`} role="tabpanel" width="100%">
              <LazyProjectMemoryPane
                isActive={activeTab === "memory"}
                workspacePath={workspacePath}
                workspaceName={workspaceName}
              />
            </VStack>
          ) : (
            <VStack id={`${baseId}-ui-quality`} role="tabpanel" width="100%">
              <LazyUiQualitySettingsPane
                isActive={activeTab === "ui_quality"}
                workspacePath={workspacePath}
                projectId={projectId}
              />
            </VStack>
          )}
        </Suspense>
      </VStack>
    </ModalFrame>
  );
}
