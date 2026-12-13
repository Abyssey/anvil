import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Badge,
  Card,
  CodeBlock,
  HStack,
  IconButton,
  ScrollableArea,
  SegmentedControl,
  SegmentedControlItem,
  Spinner,
  StackItem,
  Text,
  VStack,
} from "@astryxdesign/core";
import {
  ArrowPathIcon,
  ArrowsPointingOutIcon,
  CheckIcon,
  Square2StackIcon,
} from "@heroicons/react/24/outline";
import { formatErrorMessage } from "@/shared/errors";
import { ModalFrame, renderCompactIcon } from "@/shared/ui";
import { bindDiagramStage } from "./diagramStage";
import type { MermaidRenderResult } from "./mermaidRenderer";

type MermaidRendererModule = typeof import("./mermaidRenderer");
type ViewMode = "diagram" | "source";
type ReadyResult = Extract<MermaidRenderResult, { readonly ok: true }>;
type RenderState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly result: ReadyResult; readonly module: MermaidRendererModule }
  | { readonly status: "error"; readonly error: string };

let rendererPromise: Promise<MermaidRendererModule> | undefined;
const loadMermaidRenderer = (): Promise<MermaidRendererModule> => {
  if (!rendererPromise) {
    rendererPromise = import("./mermaidRenderer").catch((err) => {
      rendererPromise = undefined;
      throw err;
    });
  }
  return rendererPromise;
};

export interface MermaidDiagramProps {
  readonly code: string;
  readonly label?: string;
  readonly isFinal?: boolean;
}

export const MermaidDiagram = memo(function MermaidDiagram({ code, label, isFinal = true }: MermaidDiagramProps) {
  const [renderState, setRenderState] = useState<RenderState>({ status: "loading" });
  const [viewMode, setViewMode] = useState<ViewMode>("diagram");
  const [expandedViewMode, setExpandedViewMode] = useState<ViewMode>("diagram");
  const [copied, setCopied] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isZoomed, setIsZoomed] = useState(false);
  const inlineHostRef = useRef<HTMLDivElement>(null);
  const dialogHostRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const resetZoomFnRef = useRef<(() => void) | null>(null);

  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  useEffect(() => {
    if (!isFinal) return;
    let cancelled = false;
    setRenderState({ status: "loading" });
    void (async () => {
      try {
        const mod = await loadMermaidRenderer();
        const res = await mod.renderMermaidSafe(code);
        if (!cancelled) {
          setRenderState(
            res.ok
              ? { status: "ready", result: res, module: mod }
              : { status: "error", error: res.error },
          );
        }
      } catch (err) {
        if (!cancelled) {
          setRenderState({ status: "error", error: formatErrorMessage(err, "Failed to load Mermaid renderer.") });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code, isFinal]);

  useLayoutEffect(() => {
    const host = inlineHostRef.current;
    if (!host) return;
    if (renderState.status !== "ready" || viewMode !== "diagram") {
      host.replaceChildren();
      return;
    }
    const { svg, width } = renderState.result;
    host.replaceChildren(
      renderState.module.sanitizeMermaidSvgToFragment(svg, { maxWidthPx: width }),
    );
    return () => host.replaceChildren();
  }, [renderState, viewMode]);

  useLayoutEffect(() => {
    const host = dialogHostRef.current;
    if (!host) return;
    if (!isExpanded || renderState.status !== "ready" || expandedViewMode !== "diagram") {
      host.replaceChildren();
      resetZoomFnRef.current = null;
      return;
    }
    const { width: natW, height: natH, svg: rawSvg } = renderState.result;
    host.replaceChildren(
      renderState.module.sanitizeMermaidSvgToFragment(rawSvg, { stageFill: true }),
    );
    const svg = host.querySelector("svg");
    if (!svg || natW <= 0 || natH <= 0) return () => host.replaceChildren();
    const stage = bindDiagramStage(host, svg, natW, natH, setIsZoomed);
    resetZoomFnRef.current = stage.resetToFit;
    return () => {
      stage.cleanup();
      host.replaceChildren();
      resetZoomFnRef.current = null;
    };
  }, [isExpanded, renderState, expandedViewMode]);

  const sourceText =
    renderState.status === "ready" && renderState.result.repairedSource
      ? renderState.result.repairedSource
      : code;

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard?.writeText(sourceText);
      setCopied(true);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }, [sourceText]);

  if (!isFinal) return <CodeBlock code={code} language="plaintext" isWrapped width="100%" />;

  const isReady = renderState.status === "ready";
  const isRepaired = isReady && renderState.result.repaired;
  const modeSwitch = (val: ViewMode, onChange: (v: ViewMode) => void, ariaLabel: string) => (
    <SegmentedControl
      value={val}
      onChange={(v) => onChange(v === "source" ? "source" : "diagram")}
      label={ariaLabel}
      size="sm"
    >
      <SegmentedControlItem value="diagram" label="Diagram" />
      <SegmentedControlItem value="source" label="Source" />
    </SegmentedControl>
  );
  const copyButton = (
    <IconButton
      label={copied ? "Copied" : "Copy"}
      tooltip={copied ? "Copied" : "Copy Mermaid source"}
      variant="ghost"
      size="sm"
      icon={renderCompactIcon(copied ? CheckIcon : Square2StackIcon)}
      onClick={() => void handleCopy()}
    />
  );
  const zoomHint = "Scroll to zoom · Drag to pan · Double-click to reset";
  const dialogSubtitle =
    expandedViewMode === "diagram"
      ? isRepaired
        ? `Auto-fixed · ${zoomHint}`
        : zoomHint
      : isRepaired
        ? "Auto-fixed"
        : undefined;

  return (
    <Card padding={3} width="100%">
      <VStack gap={2}>
        <HStack gap={2} hAlign="between" vAlign="center" wrap="wrap">
          <HStack gap={1.5} vAlign="center" wrap="wrap">
            <StackItem size="static">
              <Badge variant="neutral" label={label ? `Mermaid · ${label}` : "Mermaid"} />
            </StackItem>
            {isRepaired && (
              <StackItem size="static">
                <Badge variant="blue" label="Auto-fixed" />
              </StackItem>
            )}
            {renderState.status === "error" && (
              <StackItem size="static">
                <Badge variant="orange" label="Syntax fallback" />
              </StackItem>
            )}
          </HStack>
          <HStack gap={1} vAlign="center" wrap="wrap">
            {isReady && (
              <StackItem size="static">
                {modeSwitch(viewMode, setViewMode, "Mermaid view mode")}
              </StackItem>
            )}
            <StackItem size="static">{copyButton}</StackItem>
            {isReady && (
              <StackItem size="static">
                <IconButton
                  label="Expand"
                  tooltip="Expand diagram"
                  variant="ghost"
                  size="sm"
                  icon={renderCompactIcon(ArrowsPointingOutIcon)}
                  onClick={() => {
                    setExpandedViewMode("diagram");
                    setIsZoomed(false);
                    setIsExpanded(true);
                  }}
                />
              </StackItem>
            )}
          </HStack>
        </HStack>
        {renderState.status === "loading" && (
          <HStack gap={2} vAlign="center" padding={2} role="status">
            <Spinner size="sm" shade="subtle" aria-hidden="true" />
            <Text type="supporting" color="secondary">
              Rendering Mermaid diagram...
            </Text>
          </HStack>
        )}
        {isReady && viewMode === "diagram" && (
          <ScrollableArea
            ref={inlineHostRef}
            axis="inline"
            label={label ? `Mermaid diagram: ${label}` : "Mermaid diagram"}
            padding={2}
          />
        )}
        {isReady && viewMode === "source" && (
          <CodeBlock code={sourceText} language="plaintext" isWrapped width="100%" />
        )}
        {renderState.status === "error" && (
          <VStack gap={2}>
            <Text type="supporting" color="secondary">
              Could not render Mermaid diagram: {renderState.error}
            </Text>
            <CodeBlock code={code} language="plaintext" isWrapped width="100%" />
          </VStack>
        )}
      </VStack>
      <ModalFrame
        isOpen={isExpanded}
        onClose={() => setIsExpanded(false)}
        purpose="info"
        width="min(96vw, 1520px)"
        maxHeight="92dvh"
        padding={2}
        title={label ? `Mermaid — ${label}` : "Mermaid Diagram"}
        subtitle={dialogSubtitle}
        headerEnd={
          <HStack gap={1} vAlign="center">
            {expandedViewMode === "diagram" && isZoomed && (
              <StackItem size="static">
                <IconButton
                  label="Reset zoom"
                  tooltip="Reset to Fit (0 / double-click)"
                  variant="ghost"
                  size="sm"
                  icon={renderCompactIcon(ArrowPathIcon)}
                  onClick={() => resetZoomFnRef.current?.()}
                />
              </StackItem>
            )}
            <StackItem size="static">
              {modeSwitch(expandedViewMode, setExpandedViewMode, "Expanded Mermaid view mode")}
            </StackItem>
            <StackItem size="static">{copyButton}</StackItem>
          </HStack>
        }
      >
        {expandedViewMode === "diagram" ? (
          <ScrollableArea
            ref={dialogHostRef}
            axis="both"
            overscroll="contain"
            height="76dvh"
            label="Expanded Mermaid diagram"
            padding={0}
          />
        ) : (
          <CodeBlock code={sourceText} language="plaintext" isWrapped maxHeight="76dvh" width="100%" />
        )}
      </ModalFrame>
    </Card>
  );
});
