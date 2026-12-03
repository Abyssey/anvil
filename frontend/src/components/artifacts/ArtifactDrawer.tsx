import { useEffect, useId, useState } from "react";
import { Button, Collapsible, HStack, List, ListItem, Markdown, Section, Tab, TabList, Text, TextInput, VStack } from "@astryxdesign/core";
import { Heading } from "@astryxdesign/core/Heading";
import type { ArtifactKind } from "../../api/types";
import { useWorkspace } from "../../state/workspaceContext";
import { PlanReviewBanner } from "../chat/ShellApprovalCard";
import { MARKDOWN_PLUGINS } from "../markdown/markdownPlugins";
import { errMsg } from "../workspace/AppErrorBoundary";
const ARTIFACT_TABS: ReadonlyArray<{ value: ArtifactKind; label: string }> = [
  { value: "implementation_plan", label: "Plan" },
  { value: "task", label: "Tasks" },
  { value: "walkthrough", label: "Walkthrough" },
];

export function ArtifactDrawer() {
  const { state, actions } = useWorkspace();
  const baseId = useId();
  const [feedback, setFeedback] = useState("");
  const [saveRelPath, setSaveRelPath] = useState("docs/ONBOARDING.md");
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const activeSessionId = state.activeSession?.id ?? null;
  useEffect(() => { setFeedback(""); setSaveMessage(null); }, [activeSessionId]);
  const activeDoc = state.artifacts.artifacts.find((a) => a.kind === state.activeArtifactTab);
  const chunks = state.artifacts.walkthrough_plan?.chunks ?? [];
  const handleSave = async () => {
    if (!activeDoc) return;
    setSaveMessage(null);
    try { setSaveMessage(`Saved to ${await actions.saveArtifactToWorkspace(activeDoc.kind, saveRelPath)}`); }
    catch (err) { setSaveMessage(errMsg(err, "Failed to save artifact")); }
  };
  return (
    <VStack gap={3} padding={3}>
      <TabList role="tablist" value={state.activeArtifactTab} onChange={(val) => actions.setActiveArtifactTab(val as ArtifactKind)} size="sm" hasDivider>
        {ARTIFACT_TABS.map((t) => <Tab key={t.value} value={t.value} panelId={`${baseId}-${t.value}`} label={t.label} />)}
      </TabList>
      {state.activeSession?.pending_interrupt?.kind === "plan_review" && (
        <PlanReviewBanner
          description="Proceed to implement this plan or send revision feedback."
          topContent={
            <TextInput label="Revision feedback" isLabelHidden width="100%" value={feedback} onChange={setFeedback}
              placeholder="Optional feedback to revise the plan..." />
          }
          middleAction={
            <Button label="Request Changes" variant="secondary" size="sm"
              isDisabled={state.isStreaming || !feedback.trim()}
              onClick={() => { const text = feedback.trim(); setFeedback(""); void actions.resumeInterrupt("revise", text); }}
            />
          }
        />
      )}
      <VStack id={`${baseId}-${state.activeArtifactTab}`} role="tabpanel" width="100%">
        <Section variant="transparent" padding={2}>
          {activeDoc ? (
            <VStack gap={4} width="100%">
              <Markdown contentWidth="100%" density="compact" plugins={MARKDOWN_PLUGINS}>{activeDoc.content}</Markdown>
              {state.activeArtifactTab === "walkthrough" && chunks.length > 0 && (
                <VStack gap={2}>
                  <Heading level={4}>Walkthrough Chunks</Heading>
                  <List density="compact" hasDividers>
                    {chunks.map((chunk) => (
                      <ListItem
                        key={chunk.id}
                        label={chunk.title}
                        description={chunk.explanation}
                        endContent={
                          <HStack gap={1} wrap="wrap">
                            {chunk.file_hunks.map((fh) => (
                              <Button key={fh.path} label={`${fh.path} (${fh.hunks.join(", ")})`} size="sm"
                                variant="ghost" onClick={() => void actions.jumpToDiffHunk(fh.path, fh.hunks[0])} />
                            ))}
                          </HStack>
                        }
                      />
                    ))}
                  </List>
                </VStack>
              )}
              <Collapsible defaultIsOpen={false} trigger={<Text type="label">Save to Workspace</Text>}>
                <VStack gap={2} paddingBlockStart={2}>
                  <TextInput label="Target workspace path" width="100%" value={saveRelPath} onChange={setSaveRelPath} placeholder="docs/ONBOARDING.md" />
                  <HStack hAlign="start"><Button label="Save File" variant="secondary" size="sm" onClick={() => void handleSave()} /></HStack>
                  {saveMessage && <Text type="supporting" color="secondary">{saveMessage}</Text>}
                </VStack>
              </Collapsible>
            </VStack>
          ) : (
            <Text color="secondary">{`No ${state.activeArtifactTab.replace("_", " ")} generated yet for this session.`}</Text>
          )}
        </Section>
      </VStack>
    </VStack>
  );
}
