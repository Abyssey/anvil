/** Imperative SVG/DOM renderer for AgentTrail with strict camera (zoom/pan) preservation & Auto-follow. */
import type { TrailCameraState } from "../state/workspaceContext";
import {
  boardEdges, boardLayout, isNodeUnfolded, kidsForNode, NODE_HEIGHT, NODE_WIDTH,
  type TrailBoard, type TrailBoardLayout, type TrailComponentNode,
  type TrailEdgeKind, type TrailNodePosition, type TrailStatus, type TrailTaskItem, type TrailUiState,
} from "./agenttrailGraph";

const SVG_NS = "http://www.w3.org/2000/svg";
const STYLE_ID = "anvil-agenttrail-styles";
const MM_W = 164, MM_H = 98;

export interface AgentTrailCallbacks {
  onToggleNode: (nodeId: string) => void;
  onSelectNode?: (node: TrailComponentNode) => void;
  onJumpToDiff: (filePath: string) => void;
  onSelectTask?: (task: TrailTaskItem) => void;
  onZoomChange?: (zoomPct: number) => void;
  onUserCameraAdjust?: () => void;
  onCameraChange?: (camera: Omit<TrailCameraState, "autoFollow">) => void;
}

export interface AgentTrailUpdateOptions {
  autoFollow?: boolean;
  showMinimap?: boolean;
}

export interface AgentTrailController {
  update: (board: TrailBoard, ui: TrailUiState, callbacks: AgentTrailCallbacks, options?: AgentTrailUpdateOptions) => void;
  zoomBy: (factor: number) => void;
  fit: () => void;
  focusNode: (nodeId: string | null) => void;
  getZoomPercent: () => number;
  getTransform: () => { zoom: number; panX: number; panY: number };
  destroy: () => void;
}

const STATUS_CLS: Record<TrailStatus, string> = { active: "at-active", done: "at-done", blocked: "at-blocked", pending: "at-pending" };
const EDGE_CLS: Record<TrailEdgeKind, string> = {
  active: "at-edge at-edge-active", done: "at-edge at-edge-done",
  blocked: "at-edge at-edge-blocked", link: "at-edge at-edge-link", need: "at-edge at-edge-need",
};

const truncate = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1)).trimEnd()}…`);

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number | undefined> = {}, text?: string): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

function htmlEl<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function bindActivate(el: Element, action: (e: Event) => void): void {
  el.addEventListener("click", (e) => { e.stopPropagation(); action(e); });
  el.addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key === "Enter" || ke.key === " ") { ke.preventDefault(); ke.stopPropagation(); action(ke); }
  });
}

const STAGE_CSS = `
.at-stage {
  position: relative; width: 100%; height: 100%; min-height: 320px; overflow: hidden; border-radius: 12px;
  background: light-dark(#f8fafc, #0b0e14); border: 1px solid light-dark(#d8dee4, #222730);
  user-select: none; touch-action: none; font-family: var(--font-family-body, system-ui, -apple-system, sans-serif);
}
.at-grid-svg { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.at-grid-dot { fill: light-dark(rgba(15, 23, 42, 0.12), rgba(255, 255, 255, 0.1)); }
.at-viewport { position: relative; width: 100%; height: 100%; cursor: grab; outline: none; }
.at-viewport.at-dragging { cursor: grabbing; }
.at-world-svg { display: block; width: 100%; height: 100%; }
.at-region-box {
  fill: light-dark(rgba(255, 255, 255, 0.78), rgba(16, 19, 26, 0.62));
  stroke: light-dark(rgba(15, 23, 42, 0.1), rgba(255, 255, 255, 0.08)); stroke-width: 1.25;
}
.at-region-box.at-live { stroke: rgba(233, 162, 59, 0.45); }
.at-region-label {
  fill: light-dark(#64748b, #8b949e);
  font: 600 12px/16px var(--font-family-body, system-ui, sans-serif);
}
.at-card { cursor: pointer; }
.at-card:focus-visible .at-card-box { stroke: light-dark(#0969da, #58a6ff); stroke-width: 2; }
.at-card-box {
  fill: light-dark(#ffffff, #141821); stroke: light-dark(#d0d7de, #2c3340);
  stroke-width: 1.5;
}
.at-card:hover .at-card-box { fill: light-dark(#f6f8fa, #191f2b); stroke: light-dark(#afb8c1, #465063); }
.at-card.at-selected .at-card-box { stroke: light-dark(#0969da, #58a6ff); stroke-width: 2; }
.at-card.at-done .at-card-box { stroke: light-dark(rgba(26, 127, 55, 0.42), rgba(86, 211, 100, 0.36)); }
.at-card.at-active .at-card-box { fill: light-dark(#fffdf6, #1c1811); stroke: light-dark(#bf8700, #e9a23b); stroke-width: 1.85; }
.at-card.at-blocked .at-card-box { fill: light-dark(#fff8f8, #1f1316); stroke: light-dark(#cf222e, #f85149); stroke-width: 1.75; }
.at-port, .at-bar-fill, .at-mm-node { fill: light-dark(#94a3b8, #484f58); }
.at-bar-bg { fill: light-dark(#eaeef2, #252b36); }
.at-card.at-active .at-port, .at-card.at-active .at-bar-fill, .at-mm-node.at-active { fill: light-dark(#bf8700, #e9a23b); }
.at-card.at-done .at-port, .at-card.at-done .at-bar-fill, .at-mm-node.at-done { fill: light-dark(#1a7f37, #56d364); }
.at-card.at-blocked .at-port, .at-card.at-blocked .at-bar-fill, .at-mm-node.at-blocked { fill: light-dark(#cf222e, #f85149); }
.at-title { fill: light-dark(#1f2328, #f0f6fc); font: 600 13.5px/18px var(--font-family-body, system-ui, sans-serif); }
.at-meta { fill: light-dark(#57606a, #9ea7b3); font: 400 11.5px/16px var(--font-family-body, system-ui, sans-serif); }
.at-action {
  fill: light-dark(#475569, #8b949e);
  font: 500 11px/14px var(--font-family-body, system-ui, sans-serif);
}
.at-toggle-hit { cursor: pointer; }
.at-toggle-hit:hover .at-action { fill: light-dark(#0969da, #58a6ff); }
.at-active-word { fill: light-dark(#9a6700, #e9a23b); font: 600 11px/14px var(--font-family-body, system-ui, sans-serif); font-variant-numeric: tabular-nums; }
.at-hot-files { fill: light-dark(#9a6700, #e9a23b); font: 500 10.5px/14px var(--font-family-code, ui-monospace, monospace); }
.at-footer-hint { fill: light-dark(#6e7781, #7d8590); font: 400 10.5px/14px var(--font-family-code, ui-monospace, monospace); font-variant-numeric: tabular-nums; }
.at-status-done-bg { fill: light-dark(rgba(26, 127, 55, 0.14), rgba(86, 211, 100, 0.18)); }
.at-status-done-stroke {
  stroke: light-dark(#1a7f37, #56d364); fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round;
}
.at-status-blocked-bg, .at-task-pill.at-blocked { fill: light-dark(rgba(207, 34, 46, 0.14), rgba(248, 81, 73, 0.2)); }
.at-status-blocked-text { fill: light-dark(#cf222e, #f85149); font: 700 12px/14px var(--font-family-code, monospace); }
.at-obs-track { fill: none; stroke: light-dark(#d8dee4, #2d333d); stroke-width: 2; }
.at-obs-ring {
  fill: none; stroke: light-dark(#bf8700, #e9a23b); stroke-width: 2.25; stroke-linecap: round;
  stroke-dasharray: 22 48; transform-box: fill-box; transform-origin: center; animation: at-spin 1.15s linear infinite;
}
.at-edge { fill: none; stroke-width: 1.65; stroke-linecap: round; }
.at-edge-need { stroke: light-dark(rgba(15, 23, 42, 0.24), rgba(255, 255, 255, 0.22)); }
.at-edge-done { stroke: light-dark(rgba(26, 127, 55, 0.55), rgba(86, 211, 100, 0.5)); }
.at-edge-active { stroke: light-dark(#bf8700, #e9a23b); stroke-width: 2; stroke-dasharray: 7 6; animation: at-dash 1.2s linear infinite; }
.at-edge-blocked { stroke: light-dark(#cf222e, #f85149); stroke-dasharray: 5 4; }
.at-edge-link { stroke: light-dark(rgba(15, 23, 42, 0.18), rgba(255, 255, 255, 0.16)); stroke-dasharray: 4 4; }
.at-detail-tether { fill: none; stroke: light-dark(#afb8c1, #3b4351); stroke-width: 1.5; stroke-dasharray: 3 3; }
.at-detail-card { fill: light-dark(#f6f8fa, #11141b); stroke: light-dark(#d0d7de, #282e39); stroke-width: 1.25; }
.at-task-row-bg { fill: light-dark(#ffffff, #171b24); stroke: light-dark(#e2e8f0, #232934); stroke-width: 1; }
.at-task-row.at-clickable { cursor: pointer; }
.at-task-row.at-clickable:hover .at-task-row-bg,
.at-task-row.at-clickable:focus-visible .at-task-row-bg { fill: light-dark(#eef2ff, #1e2432); stroke: light-dark(#0969da, #58a6ff); }
.at-task-row.at-selected .at-task-row-bg { fill: light-dark(#e0f2fe, #1d2b3f); stroke: light-dark(#0969da, #58a6ff); stroke-width: 1.5; }
.at-task-title { fill: light-dark(#1f2328, #e6edf3); font: 500 11.5px/16px var(--font-family-code, ui-monospace, monospace); }
.at-task-pill { fill: light-dark(#eaeef2, #222834); }
.at-task-pill.at-diff { fill: light-dark(rgba(9, 105, 218, 0.12), rgba(88, 166, 255, 0.18)); }
.at-task-pill-text { fill: light-dark(#475569, #a5b4fc); font: 600 10px/12px var(--font-family-code, ui-monospace, monospace); font-variant-numeric: tabular-nums; }
.at-minimap {
  position: absolute; right: 12px; bottom: 12px; z-index: 2; border-radius: 10px;
  border: 1px solid light-dark(#d0d7de, #2d333d);
  background: light-dark(rgba(255, 255, 255, 0.94), rgba(20, 23, 31, 0.94));
  box-shadow: 0 8px 20px light-dark(rgba(15, 23, 42, 0.08), rgba(0, 0, 0, 0.4)); cursor: pointer;
}
.at-minimap svg { display: block; }
.at-mm-view { fill: none; stroke: light-dark(#0f172a, #e6edf3); stroke-width: 1.25; opacity: 0.75; }
@keyframes at-spin { to { transform: rotate(360deg); } }
@keyframes at-dash { to { stroke-dashoffset: -26; } }
@media (prefers-reduced-motion: reduce) { .at-obs-ring, .at-edge-active { animation: none; } }
`;

function ensureStyles(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = STAGE_CSS;
  document.head.appendChild(style);
}

function makeArrowMarker(id: string, color: string): SVGMarkerElement {
  const m = svgEl("marker", { id, viewBox: "0 0 10 10", refX: 8.5, refY: 5, markerWidth: 6.5, markerHeight: 6.5, orient: "auto" });
  m.appendChild(svgEl("path", { d: "M 0 1 L 9 5 L 0 9 z", fill: color }));
  return m;
}

function appendStatusBadge(target: SVGGElement, status: TrailStatus, cx: number, cy: number, compact: boolean): void {
  const r = compact ? 8 : 9.5, rRing = compact ? 7.5 : 9.5;
  if (status === "active") {
    target.append(svgEl("circle", { class: "at-obs-track", cx, cy, r: rRing }), svgEl("circle", { class: "at-obs-ring", cx, cy, r: rRing }));
  } else if (status === "done") {
    const d = compact ? `M ${cx - 3.5} ${cy} L ${cx - 1} ${cy + 2.5} L ${cx + 3.8} ${cy - 2.5}` : `M ${cx - 4.2} ${cy} L ${cx - 1.1} ${cy + 3.2} L ${cx + 4.6} ${cy - 3.2}`;
    target.append(svgEl("circle", { class: "at-status-done-bg", cx, cy, r }), svgEl("path", { class: "at-status-done-stroke", d }));
  } else if (status === "blocked") {
    target.append(svgEl("circle", { class: "at-status-blocked-bg", cx, cy, r }), svgEl("text", { class: "at-status-blocked-text", x: cx, y: cy + 4, "text-anchor": "middle" }, "!"));
  } else {
    target.appendChild(svgEl("circle", { cx, cy, r: compact ? 7.5 : 8.5, fill: "none", stroke: "light-dark(#cbd5e1, #343b48)", "stroke-width": compact ? 1.25 : 1.5 }));
  }
}

function buildNodeElement(
  board: TrailBoard, node: TrailComponentNode, pos: TrailNodePosition, ui: TrailUiState,
  callbacks: AgentTrailCallbacks, cachedSpinner?: SVGGElement,
): { el: SVGGElement; activeSpinner?: SVGGElement } {
  const unfolded = isNodeUnfolded(board, node, ui);
  const tasks = kidsForNode(board, node.id);
  const taskCount = tasks.length;
  const isSelected = ui.selectedNodeId === node.id;
  const g = svgEl("g", {
    class: `at-card ${STATUS_CLS[node.status]}${isSelected ? " at-selected" : ""}`,
    transform: `translate(${pos.nodeX} ${pos.nodeY})`,
    role: "button",
    tabindex: 0,
    "aria-label": `Inspect ${node.title}`,
  });

  g.append(
    svgEl("title", {}, `${node.title} — ${node.meta}`),
    svgEl("rect", { class: "at-card-box", width: NODE_WIDTH, height: NODE_HEIGHT, rx: 12 }),
  );
  if (node.needs.length > 0) g.appendChild(svgEl("circle", { class: "at-port", cx: 0, cy: NODE_HEIGHT / 2, r: 3.5 }));
  g.appendChild(svgEl("circle", { class: "at-port", cx: NODE_WIDTH, cy: NODE_HEIGHT / 2, r: 3.5 }));

  const titleMax = node.activeWord ? (node.activeWord.length > 8 ? 22 : 28) : 32;
  g.appendChild(svgEl("text", { class: "at-title", x: 16, y: 28 }, truncate(node.title, titleMax)));
  if (node.activeWord) {
    g.appendChild(svgEl("text", { class: "at-active-word", x: NODE_WIDTH - 40, y: 27, "text-anchor": "end" }, truncate(node.activeWord, 16)));
  }

  let activeSpinner: SVGGElement | undefined;
  if (node.status === "active" && cachedSpinner) {
    activeSpinner = cachedSpinner;
    g.appendChild(cachedSpinner);
  } else {
    const statusG = svgEl("g");
    appendStatusBadge(statusG, node.status, NODE_WIDTH - 22, 23, false);
    if (node.status === "active") activeSpinner = statusG;
    g.appendChild(statusG);
  }

  g.appendChild(svgEl("text", { class: "at-meta", x: 16, y: 53 }, truncate(node.meta, 42)));

  if (node.hasBar) {
    const barW = NODE_WIDTH - 32, pct = Math.max(0, Math.min(100, node.progressPct));
    g.appendChild(svgEl("rect", { class: "at-bar-bg", x: 16, y: 74, width: barW, height: 4, rx: 2 }));
    if (pct > 0) g.appendChild(svgEl("rect", { class: "at-bar-fill", x: 16, y: 74, width: Math.max(8, (barW * pct) / 100), height: 4, rx: 2 }));
  }

  if (taskCount > 0) {
    const toggleG = svgEl("g", {
      class: "at-toggle-hit",
      role: "button",
      tabindex: 0,
      "aria-expanded": String(unfolded),
      "aria-label": `${unfolded ? "Collapse" : "Unfold"} steps for ${node.title}`,
    });
    toggleG.append(
      svgEl("rect", { x: 10, y: 86, width: 148, height: 22, rx: 5, fill: "transparent" }),
      svgEl("text", { class: "at-action", x: 16, y: 101 }, unfolded ? `세부 항목 접기 (${taskCount}) ↑` : `세부 항목 보기 (${taskCount}) ↓`),
    );
    bindActivate(toggleG, () => callbacks.onToggleNode(node.id));
    g.appendChild(toggleG);
  } else {
    g.appendChild(svgEl("text", { class: "at-action", x: 16, y: 101 }, "클릭하여 상세 보기"));
  }

  const footer = node.recentFiles.length > 0
    ? truncate(node.recentFiles.slice(0, 2).map((rf) => rf.file).join(", "), 22)
    : (node.footerHint ?? "");
  if (footer) {
    g.appendChild(svgEl("text", { class: node.recentFiles.some((rf) => rf.editable) ? "at-hot-files" : "at-footer-hint", x: NODE_WIDTH - 16, y: 101, "text-anchor": "end" }, footer));
  }

  bindActivate(g, () => {
    if (node.inspect && callbacks.onSelectNode) callbacks.onSelectNode(node);
    else if (taskCount > 0) callbacks.onToggleNode(node.id);
  });
  return { el: g, activeSpinner };
}

function buildDetailElement(
  board: TrailBoard, node: TrailComponentNode, pos: TrailNodePosition, ui: TrailUiState,
  onJumpToDiff: (filePath: string) => void, onSelectTask?: (task: TrailTaskItem) => void,
): SVGGElement | null {
  if (pos.detailH <= 0) return null;
  const tasks = kidsForNode(board, node.id);
  if (tasks.length === 0) return null;
  const detailY = pos.nodeY + pos.nodeH + 16, centerX = pos.nodeX + pos.nodeW / 2;
  const container = svgEl("g");
  container.appendChild(svgEl("path", { class: "at-detail-tether", d: `M ${centerX} ${pos.nodeY + pos.nodeH} V ${detailY}` }));
  const cardGroup = svgEl("g", { transform: `translate(${pos.x} ${detailY})` });
  cardGroup.appendChild(svgEl("rect", { class: "at-detail-card", width: pos.detailW, height: pos.detailH, rx: 10 }));

  tasks.forEach((task, idx) => {
    const rowW = pos.detailW - 16;
    const isDiffOnly = Boolean(task.editable && task.filePath && !task.inspect);
    const isClickable = isDiffOnly || Boolean(task.inspect) || Boolean(task.editable && task.filePath);
    const cls = ["at-task-row", isClickable ? "at-clickable" : "", ui.selectedTaskId === task.id ? "at-selected" : ""].filter(Boolean).join(" ");
    const ariaLabel = isDiffOnly ? `Inspect diff for ${task.filePath}` : task.inspect ? `Inspect ${task.title}` : undefined;
    const rowG = svgEl("g", { class: cls, transform: `translate(8 ${8 + idx * 44})`, ...(ariaLabel ? { role: "button", tabindex: 0, "aria-label": ariaLabel } : {}) });

    rowG.append(svgEl("title", {}, task.detail ? `${task.title}\n${task.detail}` : task.title), svgEl("rect", { class: "at-task-row-bg", width: rowW, height: 38, rx: 7 }));
    appendStatusBadge(rowG, task.status, 18, 19, true);

    const badgeText = task.badge ?? task.durationLabel ?? "";
    rowG.appendChild(svgEl("text", { class: "at-task-title", x: 34, y: 23 }, truncate(task.title, badgeText ? 26 : 38)));
    if (badgeText) {
      const pillW = Math.min(112, Math.max(44, badgeText.length * 6.5 + 14)), pillX = rowW - pillW - 8;
      const pillRect = svgEl("rect", { class: `at-task-pill${task.editable ? " at-diff" : task.status === "blocked" ? " at-blocked" : ""}`, x: pillX, y: 10, width: pillW, height: 18, rx: 5 });
      const pillLabel = svgEl("text", { class: "at-task-pill-text", x: pillX + pillW / 2, y: 22.5, "text-anchor": "middle" }, truncate(badgeText, 16));
      if (!isDiffOnly && task.editable && task.filePath) {
        const fp = task.filePath;
        const diffHit = svgEl("g", { class: "at-diff-hit at-clickable", role: "button", tabindex: 0, "aria-label": `Inspect diff for ${fp}` });
        diffHit.append(pillRect, pillLabel);
        bindActivate(diffHit, () => onJumpToDiff(fp));
        rowG.appendChild(diffHit);
      } else {
        rowG.append(pillRect, pillLabel);
      }
    }
    if (isDiffOnly && task.filePath) {
      const fp = task.filePath;
      bindActivate(rowG, () => onJumpToDiff(fp));
    } else if (task.inspect && onSelectTask) {
      bindActivate(rowG, () => onSelectTask(task));
    }
    cardGroup.appendChild(rowG);
  });

  container.appendChild(cardGroup);
  return container;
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
  ensureStyles();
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
  const mmNodesG = svgEl("g"), mmViewRect = svgEl("rect", { class: "at-mm-view", x: 0, y: 0, width: 40, height: 30, rx: 3 });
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
    const box = getStageBox(), { sc, ox, oy } = minimapFit(currentLayout);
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
    if (pct !== lastZoomPct) { lastZoomPct = pct; callbacks.onZoomChange?.(pct); }
    emitCamera();
  };

  const fit = () => {
    if (!currentLayout) return;
    const box = getStageBox();
    const fitScale = Math.min((box.width - 56) / currentLayout.width, (box.height - 72) / (currentLayout.height + 44));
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

    if (forceCenter || screenX < marginX || screenX > box.width - marginX || screenY < marginY || screenY > box.height - marginY) {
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
    const box = getStageBox(), pt = origin ?? { x: box.width / 2, y: box.height / 2 };
    const nextZoom = Math.max(minZoom, Math.min(1.85, currentZoom * factor));
    panX = pt.x - ((pt.x - panX) / currentZoom) * nextZoom;
    panY = pt.y - ((pt.y - panY) / currentZoom) * nextZoom;
    currentZoom = nextZoom;
    markUserAdjusted();
    updateTransform();
  };

  let drag: { id: number; sx: number; sy: number; bx: number; by: number; moved: boolean } | null = null;
  viewport.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement | null)?.closest(".at-card, .at-task-row, .at-toggle-hit, .at-diff-hit")) return;
    viewport.setPointerCapture?.(e.pointerId);
    viewport.classList.add("at-dragging");
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, bx: panX, by: panY, moved: false };
  }, sig);
  viewport.addEventListener("pointermove", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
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
    if (e.ctrlKey || e.metaKey) zoomBy(e.deltaY < 0 ? 1.1 : 0.9, { x: e.clientX - rect.left, y: e.clientY - rect.top });
    else { panX -= e.deltaX; panY -= e.deltaY; markUserAdjusted(); updateTransform(); }
  }, { passive: false, signal: listenerAbort.signal });
  viewport.addEventListener("dblclick", (e) => {
    if (!(e.target as HTMLElement | null)?.closest(".at-card, .at-task-row, .at-toggle-hit")) fit();
  }, sig);
  minimapSvg.addEventListener("click", (e) => {
    if (!currentLayout) return;
    const rect = minimapSvg.getBoundingClientRect(), { sc, ox, oy } = minimapFit(currentLayout), box = getStageBox();
    panX = box.width / 2 - ((e.clientX - rect.left - ox) / sc) * currentZoom;
    panY = box.height / 2 - ((e.clientY - rect.top - oy) / sc) * currentZoom;
    markUserAdjusted();
    updateTransform();
  }, sig);

  const resizeObserver = typeof ResizeObserver !== "undefined"
    ? new ResizeObserver(() => updateMinimapViewport())
    : null;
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
        svgEl("rect", { class: `at-region-box${board.hud.isLive ? " at-live" : ""}`, x: 0, y: 0, width: layout.width, height: layout.height + 44, rx: 18 }),
        svgEl("text", { class: "at-region-label", x: 24, y: 29 }, truncate(regionTitle, 84)),
      );

      const contentG = svgEl("g", { transform: "translate(0 44)" }), edgesG = svgEl("g"), detailsG = svgEl("g"), nodesG = svgEl("g");
      for (const edge of boardEdges(board, layout)) {
        const { x1, y1, ax, ay, bx, by, x2, y2 } = edge.curve;
        edgesG.appendChild(svgEl("path", {
          class: EDGE_CLS[edge.kind], d: `M ${x1} ${y1} C ${ax} ${ay} ${bx} ${by} ${x2} ${y2}`,
          "marker-end": edge.arrow && edge.kind !== "link" ? `url(#at-arrow-${edge.kind})` : undefined,
        }));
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
        mmNodesG.appendChild(svgEl("rect", {
          class: `at-mm-node ${node.status === "pending" ? "" : STATUS_CLS[node.status]}`.trim(),
          x: ox + p.nodeX * sc, y: oy + p.nodeY * sc, width: Math.max(4, p.nodeW * sc), height: Math.max(3, p.nodeH * sc), rx: 2,
        }));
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
    destroy: () => { resizeObserver?.disconnect(); listenerAbort.abort(); host.replaceChildren(); },
  };
}
