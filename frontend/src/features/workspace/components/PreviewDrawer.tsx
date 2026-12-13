import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Banner,
  Button,
  EmptyState,
  HStack,
  IconButton,
  SegmentedControl,
  SegmentedControlItem,
  StackItem,
  Text,
  TextInput,
  VStack,
} from "@astryxdesign/core";
import {
  ArrowPathIcon,
  ArrowRightIcon,
  ArrowTopRightOnSquareIcon,
  ComputerDesktopIcon,
  DevicePhoneMobileIcon,
  GlobeAltIcon,
} from "@heroicons/react/24/outline";
import { renderCompactIcon } from "@/shared/ui";
import {
  DEFAULT_PREVIEW_PRESETS,
  formatPreviewChipLabel,
  loadSavedPreviewUrl,
  normalizeLocalPreviewUrl,
  savePreviewUrl,
} from "../previewUrls";
import { useWorkspaceStore } from "../store";
import {
  mountPreviewFrame,
  type PreviewFrameHandle,
  type PreviewViewport,
} from "./previewFrame";

export interface PreviewDrawerProps {
  readonly detectedUrls: readonly string[];
}

export const PreviewDrawer = memo(function PreviewDrawer({ detectedUrls }: PreviewDrawerProps) {
  const workspacePath = useWorkspaceStore((s) => s.workspacePath);
  const projectKey = workspacePath ?? "__default__";

  const [inputUrl, setInputUrl] = useState("");
  const [activeUrl, setActiveUrl] = useState<string | null>(null);
  const [viewport, setViewport] = useState<PreviewViewport>("desktop");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const hostRef = useRef<HTMLElement | null>(null);
  const frameRef = useRef<PreviewFrameHandle | null>(null);

  useEffect(() => {
    const saved = loadSavedPreviewUrl(projectKey);
    const initial = saved ?? detectedUrls[0] ?? null;
    setValidationError(null);
    setActiveUrl(initial);
    setInputUrl(initial ?? "");
    // Re-sync saved URL only when switching workspaces/projects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectKey]);

  const navigateTo = useCallback(
    (rawUrl: string) => {
      const checked = normalizeLocalPreviewUrl(rawUrl);
      if (!checked.ok) {
        setValidationError(checked.error);
        return;
      }
      setValidationError(null);
      setInputUrl(checked.url);
      savePreviewUrl(projectKey, checked.url);
      setIsLoading(true);
      if (checked.url === activeUrl && frameRef.current) {
        frameRef.current.reload();
      } else {
        setActiveUrl(checked.url);
      }
    },
    [activeUrl, projectKey],
  );

  const handleSubmit = useCallback(() => {
    navigateTo(inputUrl);
  }, [inputUrl, navigateTo]);

  const handleReload = useCallback(() => {
    if (!activeUrl) return;
    setValidationError(null);
    setIsLoading(true);
    frameRef.current?.reload();
  }, [activeUrl]);

  const handleOpenExternal = useCallback(() => {
    if (!activeUrl) return;
    window.open(activeUrl, "_blank", "noopener,noreferrer");
  }, [activeUrl]);

  useEffect(() => {
    const host = hostRef.current;
    if (!activeUrl || !host) {
      frameRef.current?.destroy();
      frameRef.current = null;
      return;
    }
    if (!frameRef.current) {
      setIsLoading(true);
      frameRef.current = mountPreviewFrame(host, {
        url: activeUrl,
        viewport,
        onLoad: () => setIsLoading(false),
        onError: () => setIsLoading(false),
      });
    } else {
      frameRef.current.setUrl(activeUrl);
    }
  }, [activeUrl, viewport]);

  useEffect(() => {
    frameRef.current?.setViewport(viewport);
  }, [viewport]);

  useEffect(
    () => () => {
      frameRef.current?.destroy();
      frameRef.current = null;
    },
    [],
  );

  const quickUrls = useMemo(
    () => (detectedUrls.length > 0 ? detectedUrls : DEFAULT_PREVIEW_PRESETS),
    [detectedUrls],
  );

  return (
    <VStack gap={2} padding={3} width="100%" height="100%">
      <HStack gap={1} vAlign="center" width="100%">
        <StackItem size="fill">
          <TextInput
            type="url"
            label="Preview URL"
            isLabelHidden
            size="sm"
            width="100%"
            placeholder="http://localhost:5173"
            value={inputUrl}
            onChange={(val) => {
              setInputUrl(val);
              if (validationError) setValidationError(null);
            }}
            onEnter={handleSubmit}
            isLoading={isLoading}
            hasAutoCorrect={false}
            hasSpellCheck={false}
          />
        </StackItem>
        <StackItem size="static">
          <IconButton
            label="Load preview URL"
            tooltip="Open in preview"
            variant="secondary"
            size="sm"
            icon={renderCompactIcon(ArrowRightIcon)}
            onClick={handleSubmit}
          />
        </StackItem>
        <StackItem size="static">
          <IconButton
            label="Reload preview"
            tooltip="Reload preview"
            variant="ghost"
            size="sm"
            icon={renderCompactIcon(ArrowPathIcon)}
            isDisabled={!activeUrl}
            onClick={handleReload}
          />
        </StackItem>
        <StackItem size="static">
          <IconButton
            label="Open preview in new tab"
            tooltip="Open in new tab"
            variant="ghost"
            size="sm"
            icon={renderCompactIcon(ArrowTopRightOnSquareIcon)}
            isDisabled={!activeUrl}
            onClick={handleOpenExternal}
          />
        </StackItem>
      </HStack>

      <HStack gap={2} vAlign="center" hAlign="between" wrap="wrap" width="100%">
        <SegmentedControl
          label="Preview viewport"
          size="sm"
          value={viewport}
          onChange={(next) => setViewport(next === "mobile" ? "mobile" : "desktop")}
        >
          <SegmentedControlItem
            value="desktop"
            label="Desktop"
            icon={renderCompactIcon(ComputerDesktopIcon)}
          />
          <SegmentedControlItem
            value="mobile"
            label="Mobile 390px"
            icon={renderCompactIcon(DevicePhoneMobileIcon)}
          />
        </SegmentedControl>

        <HStack gap={1} vAlign="center" wrap="wrap">
          <Text type="supporting" color="secondary">
            {detectedUrls.length > 0 ? "Detected:" : "Ports:"}
          </Text>
          {quickUrls.map((url) => (
            <Button
              key={url}
              label={formatPreviewChipLabel(url)}
              size="sm"
              variant={activeUrl === url ? "secondary" : "ghost"}
              onClick={() => navigateTo(url)}
            />
          ))}
        </HStack>
      </HStack>

      {validationError && <Banner status="warning" title={validationError} />}

      {activeUrl ? (
        <StackItem size="fill">
          <VStack
            ref={hostRef}
            width="100%"
            height="100%"
            minHeight={480}
            hAlign={viewport === "mobile" ? "center" : "stretch"}
            isScrollable
          />
        </StackItem>
      ) : (
        <StackItem size="fill">
          <VStack vAlign="center" hAlign="center" height="100%" padding={4}>
            <EmptyState
              icon={renderCompactIcon(GlobeAltIcon)}
              title="Live localhost preview"
              description="Enter a localhost or 127.0.0.1 URL above, or click a detected dev server port."
              isCompact
            />
          </VStack>
        </StackItem>
      )}
    </VStack>
  );
});
