import { memo, Suspense, useMemo } from "react";
import { IconButton, Spinner, Text, Toolbar, VStack } from "@astryxdesign/core";
import { XMarkIcon } from "@heroicons/react/24/outline";
import { renderCompactIcon } from "@/shared/ui";
import { LazyArtifactDrawer } from "@/features/agent";
import { useSessionsStore } from "@/features/sessions";
import {
  extractLocalPreviewUrls,
  LazyDiffDrawer,
  LazyFileExplorerDrawer,
  LazyPreviewDrawer,
} from "@/features/workspace";
import {
  jumpToDiffHunk,
  resumeInterrupt,
  revertDiffFiles,
  saveArtifactToWorkspace,
} from "@/app/orchestration/workbenchActions";
import type { RightDrawerTab } from "@/app/workbenchUiStore";

type DrawerKey = Exclude<RightDrawerTab, null>;
export const DRAWER_TITLES: Record<DrawerKey, string> = {
  files: "Files",
  diff: "Diff",
  artifacts: "Artifacts",
  preview: "Preview",
};

const ConnectedPreviewDrawer = memo(function ConnectedPreviewDrawer() {
  const messages = useSessionsStore((s) => s.messages);
  const streamingContent = useSessionsStore((s) => s.streamingAssistant?.content ?? "");
  const streamingTools = useSessionsStore((s) => s.streamingAssistant?.toolCalls);

  const detectedUrls = useMemo(() => {
    const texts: string[] = [];
    for (const msg of messages) {
      if (msg.content) texts.push(msg.content);
      if (msg.tool_calls) {
        for (const tc of msg.tool_calls) {
          if (tc.output) texts.push(tc.output);
        }
      }
    }
    if (streamingContent) texts.push(streamingContent);
    if (streamingTools) {
      for (const tc of streamingTools) {
        if (tc.output) texts.push(tc.output);
      }
    }
    return extractLocalPreviewUrls(texts);
  }, [messages, streamingContent, streamingTools]);

  return <LazyPreviewDrawer detectedUrls={detectedUrls} />;
});

export interface RightInspectorDrawerProps {
  rightDrawerTab: RightDrawerTab;
  activeSessionId: string | null;
  isStreaming: boolean;
  isPlanReviewPending: boolean;
  onClose: () => void;
}

export const RightInspectorDrawer = memo(function RightInspectorDrawer({
  rightDrawerTab,
  activeSessionId,
  isStreaming,
  isPlanReviewPending,
  onClose,
}: RightInspectorDrawerProps) {
  return (
    <>
      <Toolbar
        label="Drawer header"
        dividers={["bottom"]}
        startContent={<Text type="label" weight="semibold">{DRAWER_TITLES[rightDrawerTab ?? "diff"]}</Text>}
        endContent={<IconButton label="Close drawer" variant="ghost" size="sm" icon={renderCompactIcon(XMarkIcon)} onClick={onClose} />}
      />
      <Suspense fallback={<VStack padding={4} hAlign="center"><Spinner size="sm" shade="subtle" /></VStack>}>
        {rightDrawerTab === "artifacts" && (
          <LazyArtifactDrawer
            activeSessionId={activeSessionId}
            isStreaming={isStreaming}
            isPlanReviewPending={isPlanReviewPending}
            onResumePlanReview={(decision, fb) =>
              void (fb !== undefined ? resumeInterrupt(decision, fb) : resumeInterrupt(decision))
            }
            onSaveArtifactToWorkspace={saveArtifactToWorkspace}
            onJumpToDiffHunk={jumpToDiffHunk}
          />
        )}
        {rightDrawerTab === "files" && <LazyFileExplorerDrawer />}
        {rightDrawerTab === "diff" && (
          <LazyDiffDrawer
            activeSessionId={activeSessionId}
            isStreaming={isStreaming}
            onRevertDiffFiles={revertDiffFiles}
          />
        )}
        {rightDrawerTab === "preview" && <ConnectedPreviewDrawer />}
      </Suspense>
    </>
  );
});
