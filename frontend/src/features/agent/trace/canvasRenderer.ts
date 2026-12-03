/** Imperative SVG/DOM renderer for AgentTrail with strict camera preservation & Auto-follow. */
import {
  buildDetailElement,
  buildNodeElement,
  STATUS_CLS,
  svgEl,
  truncateLabel,
  type AgentTrailCallbacks,
} from "./canvasNodes";
import { ensureTrailStageStyles } from "./canvasStyles";
import { boardEdges, boardLayout } from "./graphLayout";
import type {
  TrailBoard,
  TrailBoardLayout,
  TrailCameraState,
  TrailEdgeKind,
  TrailUiState,
} from "./types";

export type { AgentTrailCallbacks } from "./canvasNodes";

const MM_W = 164,
  MM_H = 98;

export interface AgentTrailUpdateOptions {
  autoFollow?: boolean;
  showMinimap?: boolean;
}

export interface AgentTrailController {
  update: (
    board: TrailBoard,
    ui: TrailUiState,
    callbacks: AgentTrailCallbacks,
    options?: AgentTrailUpdateOptions,
  ) => void;
  zoomBy: (factor: number) => void;
  fit: () => void;
  focusNode: (nodeId: string | null) => void;
  getZoomPercent: () => number;
  getTransform: () => { zoom: number; panX: number; panY: number };
  destroy: () => void;
}

const EDGE_CLS: Record<TrailEdgeKind, string> = {
  active: "at-edge at-edge-active",
  done: "at-edge at-edge-done",
  blocked: "at-edge at-edge-blocked",
  link: "at-edge at-edge-link",
  need: "at-edge at-edge-need",
};

function htmlEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function makeArrowMarker(id: string, color: string): SVGMarkerElement {
  const m = svgEl("marker", {
    id,
    viewBox: "0 0 10 10",
    refX: 8.5,
    refY: 5,
    markerWidth: 6.5,
    markerHeight: 6.5,
    orient: "auto",
  });
  m.appendChild(svgEl("path", { d: "M 0 1 L 9 5 L 0 9 z", fill: color }));
  return m;
}

const minimapFit = (layout: TrailBoardLayout) => {
  const sc = Math.min((MM_W - 12) / layout.width, (MM_H - 12) / layout.height);
  return { sc, ox: (MM_W - layout.width * sc) / 2, oy: (MM_H - layout.height * sc) / 2 };
};

export function mountAgentTrailStage(
  host: HTMLElement,
  initialCallbacks: AgentTrailCallbacks,
  initialCamera?: Omit<TrailCameraState, "autoFollow"> | null,
): AgentTrailController {
  ensureTrailStageStyles();
  const listenerAbort = new AbortController();
  const sig = { signal: listenerAbort.signal };
  let callbacks = initialCallbacks;
  let currentLayout: TrailBoardLayout | null = null;
  let currentZoom = initialCamera?.zoom ?? 1;
  let minZoom = 0.22;
  let panX = initialCamera?.panX ?? 28;
  let panY = initialCamera?.panY ?? 28;
  let userAdjusted = initialCamera?.userAdjusted ?? false;
  let hasInitialFit = Boolean(initialCamera);
  let lastZoomPct = -1;
  const activeSpinners = new Map<string, SVGGElement>();

  const root = htmlEl("div", "at-stage");
  const gridSvg = svgEl("svg", { class: "at-grid-svg", "aria-hidden": "true" });
  const defsGrid = svgEl("defs");
  const pat = svgEl("pattern", { id: "at-dot-grid", width: 24, height: 24, patternUnits: "userSpaceOnUse" });
  pat.appendChild(svgEl("circle", { class: "at-grid-dot", cx: 1, cy: 1, r: 1 }));
  defsGrid.appendChild(pat);
  gridSvg.append(defsGrid, svgEl("rect", { width: "100%", height: "100%", fill: "url(#at-dot-grid)" }));

  const viewport = htmlEl("div", "at-viewport");
  const worldSvg = svgEl("svg", { class: "at-world-svg", role: "img", "aria-label": "AgentTrail live execution graph" });
  const worldDefs = svgEl("defs");
  worldDefs.append(
    makeArrowMarker("at-arrow-need", "light-dark(#94a3b8, #6e7681)"),
    makeArrowMarker("at-arrow-done", "light-dark(#1a7f37, #56d364)"),
    makeArrowMarker("at-arrow-active", "light-dark(#bf8700, #e9a23b)"),
    makeArrowMarker("at-arrow-blocked", "light-dark(#cf222e, #f85149)"),
  );
  const worldG = svgEl("g", { class: "at-world" });
  worldSvg.append(worldDefs, worldG);
  viewport.appendChild(worldSvg);

  const minimapEl = htmlEl("div", "at-minimap");
  const minimapSvg = svgEl("svg", { width: MM_W, height: MM_H, "aria-label": "Execution minimap" });
  const mmNodesG = svgEl("g"),
    mmViewRect = svgEl("rect", { class: "at-mm-view", x: 0, y: 0, width: 40, height: 30, rx: 3 });
  minimapSvg.append(mmNodesG, mmViewRect);
  minimapEl.appendChild(minimapSvg);
  root.append(gridSvg, viewport, minimapEl);
  host.replaceChildren(root);

  const getStageBox = () => {
    const r = viewport.getBoundingClientRect();
    return { width: r.width > 40 ? r.width : 1040, height: r.height > 40 ? r.height : 520 };
  };

  const updateMinimapViewport = () => {
    if (!currentLayout) return;
    const box = getStageBox(),
      { sc, ox, oy } = minimapFit(currentLayout);
    mmViewRect.setAttribute("x", String(ox + (-panX / currentZoom) * sc));
    mmViewRect.setAttribute("y", String(oy + (-panY / currentZoom) * sc));
    mmViewRect.setAttribute("width", String(Math.max(8, (box.width / currentZoom) * sc)));
    mmViewRect.setAttribute("height", String(Math.max(8, (box.height / currentZoom) * sc)));
  };

  const emitCamera = () => {
    callbacks.onCameraChange?.({ zoom: currentZoom, panX, panY, userAdjusted });
  };

  const updateTransform = () => {
    worldG.setAttribute("transform", `translate(${panX} ${panY}) scale(${currentZoom})`);
    updateMinimapViewport();
    const pct = Math.round(currentZoom * 100);
    if (pct !== lastZoomPct) {
      lastZoomPct = pct;
      callbacks.onZoomChange?.(pct);
    }
    emitCamera();
  };

  const fit = () => {
    if (!currentLayout) return;
    const box = getStageBox();
    const fitScale = Math.min(
      (box.width - 56) / currentLayout.width,
      (box.height - 72) / (currentLayout.height + 44),
    );
    minZoom = Math.max(0.18, Math.min(0.5, fitScale * 0.65));
    currentZoom = Math.max(minZoom, Math.min(1.0, fitScale));
    panX = Math.max(24, (box.width - currentLayout.width * currentZoom) / 2);
    panY = Math.max(20, (box.height - (currentLayout.height + 44) * currentZoom) / 2);
    userAdjusted = false;
    hasInitialFit = true;
    updateTransform();
  };

  const panNodeIntoView = (nodeId: string | null, forceCenter = false) => {
    if (!nodeId || !currentLayout) return;
    const p = currentLayout.pos[nodeId];
    if (!p) return;
    const box = getStageBox();
    const nodeCenterX = (p.nodeX + p.nodeW / 2) * currentZoom;
    const nodeCenterY = (p.nodeY + 44 + p.nodeH / 2) * currentZoom;
    const screenX = panX + nodeCenterX;
    const screenY = panY + nodeCenterY;
    const marginX = Math.min(200, box.width * 0.25);
    const marginY = Math.min(130, box.height * 0.24);

    if (
      forceCenter ||
      screenX < marginX ||
      screenX > box.width - marginX ||
      screenY < marginY ||
      screenY > box.height - marginY
    ) {
      panX = box.width * 0.55 - nodeCenterX;
      panY = Math.max(20, box.height * 0.45 - nodeCenterY);
      updateTransform();
    }
  };

  const markUserAdjusted = () => {
    userAdjusted = true;
    callbacks.onUserCameraAdjust?.();
  };

  const zoomBy = (factor: number, origin?: { x: number; y: number }) => {
    const box = getStageBox(),
      pt = origin ?? { x: box.width / 2, y: box.height / 2 };
    const nextZoom = Math.max(minZoom, Math.min(1.85, currentZoom * factor));
    panX = pt.x - ((pt.x - panX) / currentZoom) * nextZoom;
    panY = pt.y - ((pt.y - panY) / currentZoom) * nextZoom;
    currentZoom = nextZoom;
    markUserAdjusted();
    updateTransform();
  };

  let drag: { id: number; sx: number; sy: number; bx: number; by: number; moved: boolean } | null = null;
  viewport.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement | null)?.closest(".at-card, .at-task-row, .at-toggle-hit, .at-diff-hit")) {
      return;
    }
    viewport.setPointerCapture?.(e.pointerId);
    viewport.classList.add("at-dragging");
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, bx: panX, by: panY, moved: false };
  }, sig);
  viewport.addEventListener("pointermove", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.sx,
      dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    panX = drag.bx + dx;
    panY = drag.by + dy;
    markUserAdjusted();
    updateTransform();
  }, sig);
  const endDrag = (e: PointerEvent) => {
    if (!drag || drag.id !== e.pointerId) return;
    viewport.releasePointerCapture?.(e.pointerId);
    viewport.classList.remove("at-dragging");
    drag = null;
  };
  viewport.addEventListener("pointerup", endDrag, sig);
  viewport.addEventListener("pointercancel", endDrag, sig);
  viewport.addEventListener("wheel", (e) => {
    e.preventDefault();
    const rect = viewport.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      zoomBy(e.deltaY < 0 ? 1.1 : 0.9, { x: e.clientX - rect.left, y: e.clientY - rect.top });
    } else {
      panX -= e.deltaX;
      panY -= e.deltaY;
      markUserAdjusted();
      updateTransform();
    }
  }, { passive: false, signal: listenerAbort.signal });
  viewport.addEventListener("dblclick", (e) => {
    if (!(e.target as HTMLElement | null)?.closest(".at-card, .at-task-row, .at-toggle-hit")) fit();
  }, sig);
  minimapSvg.addEventListener("click", (e) => {
    if (!currentLayout) return;
    const rect = minimapSvg.getBoundingClientRect(),
      { sc, ox, oy } = minimapFit(currentLayout),
      box = getStageBox();
    panX = box.width / 2 - ((e.clientX - rect.left - ox) / sc) * currentZoom;
    panY = box.height / 2 - ((e.clientY - rect.top - oy) / sc) * currentZoom;
    markUserAdjusted();
    updateTransform();
  }, sig);

  const resizeObserver =
    typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => updateMinimapViewport()) : null;
  resizeObserver?.observe(viewport);

  return {
    update: (board, ui, nextCallbacks, options) => {
      callbacks = nextCallbacks;
      const box = getStageBox();
      const maxCols = box.width < 820 ? 2 : 3;
      const layout = boardLayout(board, ui, maxCols);
      currentLayout = layout;
      const showMm = (options?.showMinimap ?? true) && box.width >= 620;
      minimapEl.style.display = showMm ? "block" : "none";

      const nextSpinners = new Map<string, SVGGElement>();
      const regionTitle = `${board.project}${board.branch ? ` (${board.branch})` : ""} · ${board.hud.headline}`;
      worldG.replaceChildren(
        svgEl("rect", {
          class: `at-region-box${board.hud.isLive ? " at-live" : ""}`,
          x: 0,
          y: 0,
          width: layout.width,
          height: layout.height + 44,
          rx: 18,
        }),
        svgEl("text", { class: "at-region-label", x: 24, y: 29 }, truncateLabel(regionTitle, 84)),
      );

      const contentG = svgEl("g", { transform: "translate(0 44)" }),
        edgesG = svgEl("g"),
        detailsG = svgEl("g"),
        nodesG = svgEl("g");
      for (const edge of boardEdges(board, layout)) {
        const { x1, y1, ax, ay, bx, by, x2, y2 } = edge.curve;
        edgesG.appendChild(
          svgEl("path", {
            class: EDGE_CLS[edge.kind],
            d: `M ${x1} ${y1} C ${ax} ${ay} ${bx} ${by} ${x2} ${y2}`,
            "marker-end": edge.arrow && edge.kind !== "link" ? `url(#at-arrow-${edge.kind})` : undefined,
          }),
        );
      }
      for (const node of layout.phases) {
        const p = layout.pos[node.id];
        if (!p) continue;
        const built = buildNodeElement(board, node, p, ui, callbacks, activeSpinners.get(node.id));
        if (built.activeSpinner) nextSpinners.set(node.id, built.activeSpinner);
        nodesG.appendChild(built.el);
        const detailEl = buildDetailElement(board, node, p, ui, callbacks.onJumpToDiff, callbacks.onSelectTask);
        if (detailEl) detailsG.appendChild(detailEl);
      }
      activeSpinners.clear();
      for (const [k, v] of nextSpinners) activeSpinners.set(k, v);
      contentG.append(edgesG, detailsG, nodesG);
      worldG.appendChild(contentG);

      mmNodesG.replaceChildren();
      const { sc, ox, oy } = minimapFit(layout);
      for (const node of layout.phases) {
        const p = layout.pos[node.id];
        if (!p) continue;
        mmNodesG.appendChild(
          svgEl("rect", {
            class: `at-mm-node ${node.status === "pending" ? "" : STATUS_CLS[node.status]}`.trim(),
            x: ox + p.nodeX * sc,
            y: oy + p.nodeY * sc,
            width: Math.max(4, p.nodeW * sc),
            height: Math.max(3, p.nodeH * sc),
            rx: 2,
          }),
        );
      }

      if (!hasInitialFit) {
        fit();
      } else if (options?.autoFollow && board.activeNodeId) {
        panNodeIntoView(board.activeNodeId, false);
        updateTransform();
      } else {
        updateTransform();
      }
    },
    zoomBy: (f) => zoomBy(f),
    fit,
    focusNode: (nodeId) => panNodeIntoView(nodeId, true),
    getZoomPercent: () => Math.round(currentZoom * 100),
    getTransform: () => ({ zoom: currentZoom, panX, panY }),
    destroy: () => {
      resizeObserver?.disconnect();
      listenerAbort.abort();
      host.replaceChildren();
    },
  };
}
