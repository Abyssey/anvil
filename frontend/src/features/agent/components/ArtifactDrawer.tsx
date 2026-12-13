import { useEffect, useId, useState } from "react";
import {
  Button,
  Collapsible,
  ContextMenu,
  Divider,
  HStack,
  IconButton,
  List,
  ListItem,
  Markdown,
  Section,
  Selector,
  StackItem,
  Tab,
  TabList,
  Text,
  TextInput,
  VStack,
} from "@astryxdesign/core";
import { Heading } from "@astryxdesign/core/Heading";
import { ArrowDownTrayIcon } from "@heroicons/react/24/outline";
import { downloadTextFile } from "@/shared/download";
import { MARKDOWN_PLUGINS } from "@/shared/markdown";
import { formatErrorMessage } from "@/shared/errors";
import { renderCompactIcon } from "@/shared/ui";
import { useArtifactsStore } from "../artifactsStore";
import type { ArtifactKind } from "../artifactTypes";
import { PlanReviewBanner } from "./PlanReviewBanner";

const ARTIFACT_TABS: ReadonlyArray<{ value: ArtifactKind; label: string }> = [
  { value: "implementation_plan", label: "Plan" },
  { value: "task", label: "Tasks" },
  { value: "walkthrough", label: "Walkthrough" },
];

const DEFAULT_SAVE_PATHS: Record<ArtifactKind, string> = {
  implementation_plan: "docs/PLAN.md",
  task: "docs/TASKS.md",
  walkthrough: "docs/WALKTHROUGH.md",
};

export interface ArtifactDrawerProps {
  activeSessionId: string | null;
  isStreaming: boolean;
  isPlanReviewPending: boolean;
  onResumePlanReview: (decision: "approve" | "deny" | "revise", feedback?: string) => void;
  onSaveArtifactToWorkspace: (kind: ArtifactKind, relativePath: string) => Promise<string>;
  onJumpToDiffHunk: (path: string, hunkName?: string) => Promise<void>;
}

export function ArtifactDrawer({
  activeSessionId,
  isStreaming,
  isPlanReviewPending,
  onResumePlanReview,
  onSaveArtifactToWorkspace,
  onJumpToDiffHunk,
}: ArtifactDrawerProps) {
  const artifacts = useArtifactsStore((s) => s.artifacts);
  const activeArtifactTab = useArtifactsStore((s) => s.activeArtifactTab);
  const setActiveArtifactTab = useArtifactsStore((s) => s.setActiveArtifactTab);

  const baseId = useId();
  const [feedback, setFeedback] = useState("");
  const [saveRelPath, setSaveRelPath] = useState(DEFAULT_SAVE_PATHS[activeArtifactTab]);
  const [isSavePathCustom, setIsSavePathCustom] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [selectedPlanVersion, setSelectedPlanVersion] = useState("latest");

  const activeDoc = artifacts.artifacts.find((a) => a.kind === activeArtifactTab);

  useEffect(() => {
    setFeedback("");
    setSaveMessage(null);
    setIsSavePathCustom(false);
    setSaveRelPath(DEFAULT_SAVE_PATHS[activeArtifactTab]);
    setSelectedPlanVersion("latest");
  }, [activeSessionId]);

  useEffect(() => {
    if (!isSavePathCustom) {
      setSaveRelPath(DEFAULT_SAVE_PATHS[activeArtifactTab]);
    }
  }, [activeArtifactTab, isSavePathCustom]);

  useEffect(() => {
    setSelectedPlanVersion("latest");
  }, [activeDoc?.updated_at]);

  const rawVersions = activeArtifactTab === "implementation_plan" ? (artifacts.plan_versions ?? []) : [];
  const priorVersions = activeDoc
    ? rawVersions.filter((v) => v.content !== activeDoc.content)
    : rawVersions;
  const maxPriorVer = priorVersions.reduce((acc, v) => Math.max(acc, v.version), 0);
  const selectedSnapshot = selectedPlanVersion.startsWith("v")
    ? priorVersions.find((v) => `v${v.version}` === selectedPlanVersion)
    : undefined;
  const displayedContent = selectedSnapshot?.content ?? activeDoc?.content ?? "";
  const chunks = artifacts.walkthrough_plan?.chunks ?? [];
  const otherFiles = artifacts.walkthrough_plan?.other_files ?? [];
  const hasWalkthroughPlan = activeArtifactTab === "walkthrough" && (chunks.length > 0 || otherFiles.length > 0);

  const handleSave = async () => {
    if (!activeDoc) return;
    setSaveMessage(null);
    try {
      const saved = await onSaveArtifactToWorkspace(activeDoc.kind, saveRelPath);
      setSaveMessage(`Saved to ${saved}`);
    } catch (err) {
      setSaveMessage(formatErrorMessage(err, "Failed to save artifact"));
    }
  };

  return (
    <VStack gap={3} padding={3}>
      <VStack gap={0} width="100%">
        <HStack hAlign="between" vAlign="center" gap={2} width="100%">
          <StackItem size="fill">
            <TabList
              role="tablist"
              value={activeArtifactTab}
              onChange={(val) => setActiveArtifactTab(val as ArtifactKind)}
              size="sm"
            >
              {ARTIFACT_TABS.map((t) => (
                <Tab key={t.value} value={t.value} panelId={`${baseId}-${t.value}`} label={t.label} />
              ))}
            </TabList>
          </StackItem>
          {activeDoc && (
            <StackItem size="static">
              <HStack gap={1} vAlign="center">
                {activeArtifactTab === "implementation_plan" && priorVersions.length > 0 && (
                  <Selector
                    label="Plan version"
                    isLabelHidden
                    size="sm"
                    variant="secondary"
                    value={selectedSnapshot ? `v${selectedSnapshot.version}` : "latest"}
                    onChange={(val) => setSelectedPlanVersion(val || "latest")}
                    options={[
                      { value: "latest", label: `Latest (v${maxPriorVer + 1})` },
                      ...[...priorVersions]
                        .reverse()
                        .map((v) => ({ value: `v${v.version}`, label: `v${v.version}` })),
                    ]}
                  />
                )}
                <IconButton
                  label="Download"
                  tooltip={`Download ${activeDoc.kind}.md`}
                  size="sm"
                  variant="ghost"
                  icon={renderCompactIcon(ArrowDownTrayIcon)}
                  onClick={() => downloadTextFile(displayedContent, `${activeDoc.kind}.md`)}
                />
              </HStack>
            </StackItem>
          )}
        </HStack>
        <Divider />
      </VStack>
      {isPlanReviewPending && (
        <PlanReviewBanner
          description="Proceed to implement this plan or send revision feedback."
          isBusy={isStreaming}
          onCancel={() => onResumePlanReview("deny")}
          onApprove={() => onResumePlanReview("approve")}
          topContent={
            <TextInput
              label="Revision feedback"
              isLabelHidden
              width="100%"
              value={feedback}
              onChange={setFeedback}
              placeholder="Optional feedback to revise the plan..."
            />
          }
          middleAction={
            <Button
              label="Request Changes"
              variant="secondary"
              size="sm"
              isDisabled={isStreaming || !feedback.trim()}
              onClick={() => {
                const text = feedback.trim();
                setFeedback("");
                onResumePlanReview("revise", text);
              }}
            />
          }
        />
      )}
      <VStack id={`${baseId}-${activeArtifactTab}`} role="tabpanel" width="100%">
        <Section variant="transparent" padding={2}>
          {activeDoc || hasWalkthroughPlan ? (
            <VStack gap={4} width="100%">
              {activeDoc && (
                <>
                  {selectedSnapshot && (
                    <Text type="supporting" color="secondary">
                      {`Archived plan version v${selectedSnapshot.version} (read-only snapshot)`}
                    </Text>
                  )}
                  <ContextMenu
                    size="sm"
                    label={`Artifact actions for ${activeDoc.kind}.md`}
                    items={[
                      {
                        label: `Download ${activeDoc.kind}.md`,
                        icon: renderCompactIcon(ArrowDownTrayIcon),
                        onClick: () => downloadTextFile(displayedContent, `${activeDoc.kind}.md`),
                      },
                    ]}
                  >
                    <Markdown contentWidth="46rem" density="default" plugins={MARKDOWN_PLUGINS}>
                      {displayedContent}
                    </Markdown>
                  </ContextMenu>
                </>
              )}
              {hasWalkthroughPlan && (
                <VStack gap={2}>
                  <Heading level={4}>Walkthrough Chunks</Heading>
                  {chunks.length > 0 && (
                    <List density="compact" hasDividers>
                      {chunks.map((chunk) => (
                        <ListItem
                          key={chunk.id}
                          label={chunk.title}
                          description={chunk.explanation}
                          endContent={
                            <HStack gap={1} wrap="wrap">
                              {chunk.file_hunks.map((fh) => (
                                <Button
                                  key={fh.path}
                                  label={`${fh.path} (${fh.hunks.join(", ")})`}
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => void onJumpToDiffHunk(fh.path, fh.hunks[0])}
                                />
                              ))}
                            </HStack>
                          }
                        />
                      ))}
                    </List>
                  )}
                  {otherFiles.length > 0 && (
                    <HStack gap={1} wrap="wrap">
                      {otherFiles.map((fp) => (
                        <Button
                          key={fp}
                          label={fp}
                          size="sm"
                          variant="ghost"
                          onClick={() => void onJumpToDiffHunk(fp)}
                        />
                      ))}
                    </HStack>
                  )}
                </VStack>
              )}
              {activeDoc && (
                <Collapsible defaultIsOpen={false} trigger={<Text type="label">Save to Workspace</Text>}>
                  <VStack gap={2} paddingBlockStart={2}>
                    <TextInput
                      label="Target workspace path"
                      width="100%"
                      value={saveRelPath}
                      onChange={(val) => {
                        setSaveRelPath(val);
                        setIsSavePathCustom(
                          val.trim().length > 0 && val !== DEFAULT_SAVE_PATHS[activeArtifactTab],
                        );
                      }}
                      placeholder={DEFAULT_SAVE_PATHS[activeArtifactTab]}
                    />
                    <HStack hAlign="start">
                      <Button
                        label="Save File"
                        variant="secondary"
                        size="sm"
                        onClick={() => void handleSave()}
                      />
                    </HStack>
                    {saveMessage && (
                      <Text type="supporting" color="secondary">
                        {saveMessage}
                      </Text>
                    )}
                  </VStack>
                </Collapsible>
              )}
            </VStack>
          ) : (
            <Text color="secondary">
              {`No ${activeArtifactTab.replace("_", " ")} generated yet for this session.`}
            </Text>
          )}
        </Section>
      </VStack>
    </VStack>
  );
}
