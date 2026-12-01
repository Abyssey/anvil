import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Badge, Card, CodeBlock, HStack, IconButton, ScrollableArea,
  SegmentedControl, SegmentedControlItem, Spinner, StackItem, Text, VStack,
} from "@astryxdesign/core";
import { ArrowPathIcon, ArrowsPointingOutIcon, CheckIcon, Square2StackIcon } from "@heroicons/react/24/outline";
import type { MermaidRenderResult } from "../../utils/mermaidRenderer";
import { errMsg, ModalFrame, smIcon } from "../workspace/AppErrorBoundary";

type MermaidRendererModule = typeof import("../../utils/mermaidRenderer");
type ViewMode = "diagram" | "source";
type ReadyResult = Extract<MermaidRenderResult, { readonly ok: true }>;
type RenderState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly result: ReadyResult; readonly module: MermaidRendererModule }
  | { readonly status: "error"; readonly error: string };
let rendererPromise: Promise<MermaidRendererModule> | undefined;
const loadMermaidRenderer = () => (rendererPromise ??= import("../../utils/mermaidRenderer"));
const PAN_KEYS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [56, 0], ArrowRight: [-56, 0], ArrowUp: [0, 56], ArrowDown: [0, -56],
};
const fmtVb = (n: number) => String(Math.round(n * 100) / 100);
const clampAxis = (pos: number, nat: number, view: number) => {
  const pad = view >= nat ? 0 : Math.min(48, (nat - view) * 0.5);
  return Math.min(view >= nat ? 0 : nat - view + pad, Math.max(view >= nat ? nat - view : -pad, pos));
};

function getStageBox(host: HTMLElement, svg: SVGSVGElement) {
  const r = svg.getBoundingClientRect();
  if (r.width > 0 && r.height > 0) return r;
  const winW = typeof window !== "undefined" ? window.innerWidth : 0;
  const winH = typeof window !== "undefined" ? window.innerHeight : 0;
  const w = host.clientWidth || (winW > 0 ? Math.min(Math.round(winW * 0.96), 1520) - 32 : 1200);
  const h = host.clientHeight || (winH > 0 ? Math.round(winH * 0.78) : 640);
  return { left: r.left, top: r.top, width: Math.max(240, w), height: Math.max(200, h) };
}
const baseUnits = (natW: number, natH: number, boxW: number, boxH: number) =>
  Math.max(0.8, natW / Math.max(160, boxW - 48), natH / Math.max(140, boxH - 48));

function bindDiagramStage(
  host: HTMLElement, svg: SVGSVGElement, natW: number, natH: number, setIsZoomed: (z: boolean) => void,
) {
  Object.assign(host.style, { overflow: "hidden", touchAction: "none", userSelect: "none" });
  const cam = { zoom: 1, vbX: 0, vbY: 0, vbW: natW, vbH: natH, base: 1 };
  const sync = () =>
    svg.setAttribute("viewBox", `${fmtVb(cam.vbX)} ${fmtVb(cam.vbY)} ${fmtVb(cam.vbW)} ${fmtVb(cam.vbH)}`);
  const resetToFit = () => {
    const box = getStageBox(host, svg);
    const base = baseUnits(natW, natH, box.width, box.height);
    const vbW = box.width * base;
    const vbH = box.height * base;
    Object.assign(cam, { zoom: 1, base, vbW, vbH, vbX: (natW - vbW) / 2, vbY: (natH - vbH) / 2 });
    sync();
    svg.style.cursor = "zoom-in";
    setIsZoomed(false);
  };
  const zoomAt = (target: number, clientX?: number, clientY?: number) => {
    const box = getStageBox(host, svg);
    cam.base = baseUnits(natW, natH, box.width, box.height);
    const nextZoom = Math.min(Math.max(4, cam.base * 4), Math.max(1, target));
    if (nextZoom <= 1.01) return resetToFit();
    const px = clientX !== undefined ? clientX - box.left : box.width / 2;
    const py = clientY !== undefined ? clientY - box.top : box.height / 2;
    const curU = cam.vbW / box.width;
    const nextU = cam.base / nextZoom;
    const vbW = box.width * nextU;
    const vbH = box.height * nextU;
    Object.assign(cam, {
      zoom: nextZoom, vbW, vbH,
      vbX: clampAxis(cam.vbX + px * (curU - nextU), natW, vbW),
      vbY: clampAxis(cam.vbY + py * (curU - nextU), natH, vbH),
    });
    sync();
    svg.style.cursor = "grab";
    setIsZoomed(true);
  };
  const panBy = (dx: number, dy: number) => {
    if (cam.zoom <= 1.01) return;
    const curU = cam.vbW / getStageBox(host, svg).width;
    cam.vbX = clampAxis(cam.vbX - dx * curU, natW, cam.vbW);
    cam.vbY = clampAxis(cam.vbY - dy * curU, natH, cam.vbH);
    sync();
  };
  resetToFit();
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchDist = 0;
  let dragDist = 0;
  const pinch = () => {
    const [p0, p1] = [...pointers.values()];
    return p0 && p1
      ? { dist: Math.hypot(p1.x - p0.x, p1.y - p0.y), x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 }
      : null;
  };
  const ac = new AbortController();
  const sig = { signal: ac.signal };
  host.addEventListener("wheel", (e) => {
    e.preventDefault();
    const raw = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY;
    const d = Math.max(-180, Math.min(180, raw));
    if (d !== 0) zoomAt(cam.zoom * 2 ** (-d * 0.003), e.clientX, e.clientY);
  }, { passive: false, signal: ac.signal });
  host.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragDist = 0;
    if (pointers.size === 2) pinchDist = pinch()?.dist ?? 0;
    if (pointers.size === 2 || cam.zoom > 1.01) {
      host.setPointerCapture?.(e.pointerId);
      svg.style.cursor = "grabbing";
    }
  }, sig);
  host.addEventListener("pointermove", (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    if (pointers.size === 2) {
      const before = pinch();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const after = pinch();
      if (before && after && pinchDist > 0 && after.dist > 0) {
        zoomAt(cam.zoom * (after.dist / before.dist), after.x, after.y);
        panBy(after.x - before.x, after.y - before.y);
        pinchDist = after.dist;
      }
      return;
    }
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (cam.zoom <= 1.01) return;
    dragDist += Math.hypot(dx, dy);
    if (dragDist >= 3) { svg.style.cursor = "grabbing"; panBy(dx, dy); }
  }, sig);
  const onPointerEnd = (e: PointerEvent) => {
    if (!pointers.delete(e.pointerId)) return;
    host.releasePointerCapture?.(e.pointerId);
    pinchDist = 0;
    if (pointers.size === 0) svg.style.cursor = cam.zoom > 1.01 ? "grab" : "zoom-in";
  };
  host.addEventListener("pointerup", onPointerEnd, sig);
  host.addEventListener("pointercancel", onPointerEnd, sig);
  host.addEventListener("dblclick", (e) => {
    e.preventDefault();
    if (cam.zoom > 1.02) resetToFit();
    else zoomAt(Math.max(2.2, cam.base * 1.15), e.clientX, e.clientY);
  }, sig);
  window.addEventListener("keydown", (e) => {
    const t = e.target;
    const inField = t instanceof HTMLElement &&
      (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
    if (inField || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomAt(cam.zoom * 1.25); }
    else if (e.key === "-" || e.key === "_") { e.preventDefault(); zoomAt(cam.zoom / 1.25); }
    else if (e.key === "0") { e.preventDefault(); resetToFit(); }
    else if (cam.zoom > 1.01 && PAN_KEYS[e.key]) { e.preventDefault(); panBy(PAN_KEYS[e.key][0], PAN_KEYS[e.key][1]); }
  }, sig);
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => zoomAt(cam.zoom)) : null;
  ro?.observe(host);
  return {
    resetToFit,
    cleanup: () => {
      ro?.disconnect();
      ac.abort();
      for (const prop of ["overflow", "touch-action", "user-select"]) host.style.removeProperty(prop);
    },
  };
}

export interface MermaidDiagramProps {
  readonly code: string; readonly label?: string; readonly isFinal?: boolean;
}

export function MermaidDiagram({ code, label, isFinal = true }: MermaidDiagramProps) {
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
          setRenderState(res.ok ? { status: "ready", result: res, module: mod } : { status: "error", error: res.error });
        }
      } catch (err) {
        if (!cancelled) setRenderState({ status: "error", error: errMsg(err, "Failed to load Mermaid renderer.") });
      }
    })();
    return () => { cancelled = true; };
  }, [code, isFinal]);
  useLayoutEffect(() => {
    const host = inlineHostRef.current;
    if (!host) return;
    if (renderState.status !== "ready" || viewMode !== "diagram") return void host.replaceChildren();
    const { svg, width } = renderState.result;
    host.replaceChildren(renderState.module.sanitizeMermaidSvgToFragment(svg, { maxWidthPx: width }));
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
    host.replaceChildren(renderState.module.sanitizeMermaidSvgToFragment(rawSvg, { stageFill: true }));
    const svg = host.querySelector("svg");
    if (!svg || natW <= 0 || natH <= 0) return () => host.replaceChildren();
    const stage = bindDiagramStage(host, svg, natW, natH, setIsZoomed);
    resetZoomFnRef.current = stage.resetToFit;
    return () => { stage.cleanup(); host.replaceChildren(); resetZoomFnRef.current = null; };
  }, [isExpanded, renderState, expandedViewMode]);
  const sourceText = renderState.status === "ready" && renderState.result.repairedSource
    ? renderState.result.repairedSource
    : code;
  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard?.writeText(sourceText);
      setCopied(true);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
    } catch { setCopied(false); }
  }, [sourceText]);
  if (!isFinal) return <CodeBlock code={code} language="plaintext" isWrapped width="100%" />;
  const isReady = renderState.status === "ready";
  const isRepaired = isReady && renderState.result.repaired;
  const modeSwitch = (val: ViewMode, onChange: (v: ViewMode) => void, ariaLabel: string) => (
    <SegmentedControl value={val} onChange={(v) => onChange(v === "source" ? "source" : "diagram")} label={ariaLabel} size="sm">
      <SegmentedControlItem value="diagram" label="Diagram" />
      <SegmentedControlItem value="source" label="Source" />
    </SegmentedControl>
  );
  const copyButton = (
    <IconButton label={copied ? "Copied" : "Copy"} tooltip={copied ? "Copied" : "Copy Mermaid source"} variant="ghost"
      size="sm" icon={smIcon(copied ? CheckIcon : Square2StackIcon)} onClick={() => void handleCopy()} />
  );
  const zoomHint = "휠로 확대/축소 · 드래그로 이동 · 더블클릭 초기화";
  const dialogSubtitle = expandedViewMode === "diagram"
    ? (isRepaired ? `Auto-fixed · ${zoomHint}` : zoomHint)
    : (isRepaired ? "Auto-fixed" : undefined);
  return (
    <Card padding={3} width="100%">
      <VStack gap={2}>
        <HStack gap={2} hAlign="between" vAlign="center" wrap="wrap">
          <HStack gap={1.5} vAlign="center" wrap="wrap">
            <StackItem size="static"><Badge variant="neutral" label={label ? `Mermaid · ${label}` : "Mermaid"} /></StackItem>
            {isRepaired && <StackItem size="static"><Badge variant="info" label="Auto-fixed" /></StackItem>}
            {renderState.status === "error" && <StackItem size="static"><Badge variant="warning" label="Syntax fallback" /></StackItem>}
          </HStack>
          <HStack gap={1} vAlign="center" wrap="wrap">
            {isReady && <StackItem size="static">{modeSwitch(viewMode, setViewMode, "Mermaid view mode")}</StackItem>}
            <StackItem size="static">{copyButton}</StackItem>
            {isReady && (
              <StackItem size="static">
                <IconButton
                  label="Expand" tooltip="Expand diagram" variant="ghost" size="sm" icon={smIcon(ArrowsPointingOutIcon)}
                  onClick={() => { setExpandedViewMode("diagram"); setIsZoomed(false); setIsExpanded(true); }} />
              </StackItem>
            )}
          </HStack>
        </HStack>
        {renderState.status === "loading" && (
          <HStack gap={2} vAlign="center" padding={2} role="status">
            <Spinner size="sm" shade="subtle" aria-hidden="true" />
            <Text type="supporting" color="secondary">Rendering Mermaid diagram...</Text>
          </HStack>
        )}
        {isReady && viewMode === "diagram" && (
          <ScrollableArea ref={inlineHostRef} axis="inline" label={label ? `Mermaid diagram: ${label}` : "Mermaid diagram"} padding={2} />
        )}
        {isReady && viewMode === "source" && <CodeBlock code={sourceText} language="plaintext" isWrapped width="100%" />}
        {renderState.status === "error" && (
          <VStack gap={2}>
            <Text type="supporting" color="secondary">Could not render Mermaid diagram: {renderState.error}</Text>
            <CodeBlock code={code} language="plaintext" isWrapped width="100%" />
          </VStack>
        )}
      </VStack>
      <ModalFrame
        isOpen={isExpanded} onClose={() => setIsExpanded(false)} purpose="info"
        width="min(96vw, 1520px)" maxHeight="92dvh" padding={2}
        title={label ? `Mermaid — ${label}` : "Mermaid Diagram"} subtitle={dialogSubtitle}
        headerEnd={
          <HStack gap={1} vAlign="center">
            {expandedViewMode === "diagram" && isZoomed && (
              <StackItem size="static">
                <IconButton label="Reset zoom" tooltip="Reset to Fit (0 / double-click)" variant="ghost" size="sm"
                  icon={smIcon(ArrowPathIcon)} onClick={() => resetZoomFnRef.current?.()} />
              </StackItem>
            )}
            <StackItem size="static">{modeSwitch(expandedViewMode, setExpandedViewMode, "Expanded Mermaid view mode")}</StackItem>
            <StackItem size="static">{copyButton}</StackItem>
          </HStack>
        }
      >
        {expandedViewMode === "diagram" ? (
          <ScrollableArea ref={dialogHostRef} axis="both" overscroll="contain" height="76dvh" label="Expanded Mermaid diagram" padding={0} />
        ) : (
          <CodeBlock code={sourceText} language="plaintext" isWrapped maxHeight="76dvh" width="100%" />
        )}
      </ModalFrame>
    </Card>
  );
}
