import { useEffect, useId, useState } from "react";
import {
  Button,
  Collapsible,
  ContextMenu,
  HStack,
  List,
  ListItem,
  Markdown,
  Section,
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
import { errMsg, PlanReviewBanner, smIcon } from "@/shared/ui";
import { useArtifactsStore } from "../store";
import type { ArtifactKind } from "../types";

const ARTIFACT_TABS: ReadonlyArray<{ value: ArtifactKind; label: string }> = [
  { value: "implementation_plan", label: "Plan" },
  { value: "task", label: "Tasks" },
  { value: "walkthrough", label: "Walkthrough" },
];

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
  const [saveRelPath, setSaveRelPath] = useState("docs/ONBOARDING.md");
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  useEffect(() => {
    setFeedback("");
    setSaveMessage(null);
  }, [activeSessionId]);

  const activeDoc = artifacts.artifacts.find((a) => a.kind === activeArtifactTab);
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
      setSaveMessage(errMsg(err, "Failed to save artifact"));
    }
  };

  return (
    <VStack gap={3} padding={3}>
      <TabList
        role="tablist"
        value={activeArtifactTab}
        onChange={(val) => setActiveArtifactTab(val as ArtifactKind)}
        size="sm"
        hasDivider
      >
        {ARTIFACT_TABS.map((t) => (
          <Tab key={t.value} value={t.value} panelId={`${baseId}-${t.value}`} label={t.label} />
        ))}
      </TabList>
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
                  <HStack hAlign="between" vAlign="center" gap={2} width="100%">
                    <Text type="label" weight="semibold">
                      {activeDoc.title}
                    </Text>
                    <Button
                      label="Download"
                      size="sm"
                      variant="secondary"
                      icon={smIcon(ArrowDownTrayIcon)}
                      onClick={() => downloadTextFile(activeDoc.content, `${activeDoc.kind}.md`)}
                    />
                  </HStack>
                  <ContextMenu
                    size="sm"
                    label={`Artifact actions for ${activeDoc.kind}.md`}
                    items={[
                      {
                        label: `Download ${activeDoc.kind}.md`,
                        icon: smIcon(ArrowDownTrayIcon),
                        onClick: () => downloadTextFile(activeDoc.content, `${activeDoc.kind}.md`),
                      },
                    ]}
                  >
                    <Markdown contentWidth="100%" density="compact" plugins={MARKDOWN_PLUGINS}>
                      {activeDoc.content}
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
                      onChange={setSaveRelPath}
                      placeholder="docs/ONBOARDING.md"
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
