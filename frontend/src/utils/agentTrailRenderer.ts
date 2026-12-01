/** Pure SVG/DOM renderer for the live AgentTrail pipeline stage (adapted from sodiumsun/agenttrail v0.4.1, MIT). */
import {
  boardEdges, boardLayout, isNodeUnfolded, kidsForNode, NODE_HEIGHT, NODE_WIDTH,
  type TrailBoard, type TrailBoardLayout, type TrailComponentNode,
  type TrailEdgeKind, type TrailNodePosition, type TrailStatus, type TrailTaskItem, type TrailUiState,
} from "./agenttrailGraph";

const SVG_NS = "http://www.w3.org/2000/svg";
const STYLE_ID = "anvil-agenttrail-styles";
const MM_W = 160, MM_H = 96;

export interface AgentTrailCallbacks {
  onToggleNode: (nodeId: string) => void;
  onJumpToDiff: (filePath: string) => void;
  onSelectTask?: (task: TrailTaskItem) => void;
  onZoomChange?: (zoomPct: number) => void;
}

export interface AgentTrailController {
  update: (board: TrailBoard, ui: TrailUiState, callbacks: AgentTrailCallbacks) => void;
  zoomBy: (factor: number) => void;
  fit: () => void;
  getZoomPercent: () => number;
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
  position: relative; width: 100%; height: 100%; min-height: 360px; overflow: hidden; border-radius: 10px;
  background: light-dark(#fafbfc, #090b0f); border: 1px solid light-dark(#d8dee4, #222730);
  user-select: none; touch-action: none; font-family: var(--font-family-body, system-ui, -apple-system, sans-serif);
}
.at-grid-svg { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.at-grid-dot { fill: light-dark(rgba(15, 23, 42, 0.14), rgba(255, 255, 255, 0.12)); }
.at-viewport { position: relative; width: 100%; height: 100%; cursor: grab; outline: none; }
.at-viewport.at-dragging { cursor: grabbing; }
.at-world-svg { display: block; width: 100%; height: 100%; }
.at-region-box {
  fill: light-dark(rgba(255, 255, 255, 0.72), rgba(18, 21, 28, 0.58));
  stroke: light-dark(rgba(15, 23, 42, 0.12), rgba(255, 255, 255, 0.08)); stroke-width: 1.5;
}
.at-region-box.at-live { stroke: rgba(233, 162, 59, 0.45); }
.at-region-label {
  fill: light-dark(#64748b, #7d8590);
  font: 600 12.5px/16px var(--font-family-code, ui-monospace, monospace); letter-spacing: 0.06em;
}
.at-card { cursor: pointer; }
.at-card:focus-visible .at-card-box { stroke: light-dark(#0969da, #58a6ff); stroke-width: 2; }
.at-card-box {
  fill: light-dark(#ffffff, #14171f); stroke: light-dark(#d0d7de, #2c323d);
  stroke-width: 1.5; transition: stroke 160ms ease, fill 160ms ease;
}
.at-card:hover .at-card-box { fill: light-dark(#f6f8fa, #191d27); stroke: light-dark(#afb8c1, #434b5b); }
.at-card.at-done .at-card-box { stroke: light-dark(rgba(26, 127, 55, 0.42), rgba(86, 211, 100, 0.36)); }
.at-card.at-active .at-card-box { fill: light-dark(#fffdf6, #1b1812); stroke: light-dark(#bf8700, #e9a23b); stroke-width: 1.75; }
.at-card.at-blocked .at-card-box { fill: light-dark(#fff8f8, #1e1316); stroke: light-dark(#cf222e, #f85149); stroke-width: 1.65; }
.at-port, .at-bar-fill, .at-mm-node { fill: light-dark(#94a3b8, #484f58); }
.at-bar-bg { fill: light-dark(#eaeef2, #252b36); }
.at-card.at-active .at-port, .at-card.at-active .at-bar-fill, .at-mm-node.at-active { fill: light-dark(#bf8700, #e9a23b); }
.at-card.at-done .at-port, .at-card.at-done .at-bar-fill, .at-mm-node.at-done { fill: light-dark(#1a7f37, #56d364); }
.at-card.at-blocked .at-port, .at-card.at-blocked .at-bar-fill, .at-mm-node.at-blocked { fill: light-dark(#cf222e, #f85149); }
.at-kicker { fill: light-dark(#57606a, #8b949e); font: 500 10.5px/14px var(--font-family-code, ui-monospace, monospace); }
.at-title { fill: light-dark(#1f2328, #f0f6fc); font: 600 14.5px/19px var(--font-family-body, system-ui, sans-serif); }
.at-meta { fill: light-dark(#57606a, #9ea7b3); font: 400 12px/16px var(--font-family-body, system-ui, sans-serif); }
.at-action {
  fill: light-dark(#57606a, #8b949e);
  font: 600 10.5px/14px var(--font-family-code, ui-monospace, monospace); letter-spacing: 0.04em;
}
.at-active-word { fill: light-dark(#9a6700, #e9a23b); font: 600 11px/14px var(--font-family-body, system-ui, sans-serif); }
.at-hot-files { fill: light-dark(#9a6700, #e9a23b); font: 500 10.5px/14px var(--font-family-code, ui-monospace, monospace); }
.at-footer-hint { fill: light-dark(#6e7781, #7d8590); font: 400 10.5px/14px var(--font-family-code, ui-monospace, monospace); }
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
.at-task-meta { fill: light-dark(#57606a, #8b949e); font: 400 10.5px/14px var(--font-family-code, ui-monospace, monospace); }
.at-task-pill { fill: light-dark(#eaeef2, #222834); }
.at-task-pill.at-diff { fill: light-dark(rgba(9, 105, 218, 0.12), rgba(88, 166, 255, 0.18)); }
.at-task-pill-text { fill: light-dark(#475569, #a5b4fc); font: 600 10px/12px var(--font-family-code, ui-monospace, monospace); }
.at-hud {
  position: absolute; top: 14px; right: 14px; z-index: 2; width: 316px; max-width: calc(100% - 28px);
  padding: 11px 13px; border-radius: 12px; border: 1px solid light-dark(#d0d7de, #2d333d);
  background: light-dark(rgba(255, 255, 255, 0.94), rgba(20, 23, 31, 0.94));
  box-shadow: 0 10px 28px light-dark(rgba(15, 23, 42, 0.08), rgba(0, 0, 0, 0.45));
  pointer-events: none; display: flex; flex-direction: column; gap: 5px;
}
.at-hud-head { display: flex; align-items: center; gap: 7px; font-size: 12px; color: light-dark(#475569, #9ea7b3); }
.at-hud-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: light-dark(#94a3b8, #6e7681); }
.at-hud-dot.at-live { background: light-dark(#1a7f37, #56d364); animation: at-pulse 1.5s ease-in-out infinite; }
.at-hud-mode { font-weight: 600; color: light-dark(#1f2328, #f0f6fc); }
.at-hud-step { margin-left: auto; font: 500 11px/14px var(--font-family-code, ui-monospace, monospace); font-variant-numeric: tabular-nums; }
.at-hud-headline {
  font-size: 12.5px; font-weight: 600; color: light-dark(#1f2328, #f0f6fc);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.at-hud-tool {
  display: flex; align-items: baseline; gap: 6px; font: 500 11px/15px var(--font-family-code, ui-monospace, monospace);
  color: light-dark(#9a6700, #e9a23b); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.at-hud-tok { font: 400 11px/14px var(--font-family-code, ui-monospace, monospace); color: light-dark(#57606a, #8b949e); }
.at-hint {
  position: absolute; left: 14px; bottom: 14px; z-index: 2; display: flex; align-items: center; gap: 10px;
  padding: 6px 10px; border-radius: 8px; border: 1px solid light-dark(#d8dee4, #252b36);
  background: light-dark(rgba(255, 255, 255, 0.9), rgba(20, 23, 31, 0.9));
  color: light-dark(#57606a, #8b949e); font-size: 11px; pointer-events: none;
}
.at-hint-key {
  padding: 1px 5px; border-radius: 4px; border: 1px solid light-dark(#d0d7de, #343b48);
  background: light-dark(#f6f8fa, #1b202a); color: light-dark(#1f2328, #d0d7de);
  font: 600 10px/14px var(--font-family-code, ui-monospace, monospace);
}
.at-minimap {
  position: absolute; right: 14px; bottom: 14px; z-index: 2; border-radius: 10px;
  border: 1px solid light-dark(#d0d7de, #2d333d);
  background: light-dark(rgba(255, 255, 255, 0.94), rgba(20, 23, 31, 0.94));
  box-shadow: 0 8px 24px light-dark(rgba(15, 23, 42, 0.08), rgba(0, 0, 0, 0.45)); cursor: pointer;
}
.at-minimap svg { display: block; }
.at-mm-view { fill: none; stroke: light-dark(#0f172a, #e6edf3); stroke-width: 1.25; opacity: 0.75; }
@keyframes at-spin { to { transform: rotate(360deg); } }
@keyframes at-dash { to { stroke-dashoffset: -26; } }
@keyframes at-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
@media (prefers-reduced-motion: reduce) { .at-obs-ring, .at-edge-active, .at-hud-dot.at-live { animation: none; } }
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
  const r = compact ? 8 : 10, rRing = compact ? 7.5 : 10;
  if (status === "active") {
    target.append(svgEl("circle", { class: "at-obs-track", cx, cy, r: rRing }), svgEl("circle", { class: "at-obs-ring", cx, cy, r: rRing }));
  } else if (status === "done") {
    const d = compact ? `M ${cx - 3.5} ${cy} L ${cx - 1} ${cy + 2.5} L ${cx + 3.8} ${cy - 2.5}` : `M ${cx - 4.5} ${cy} L ${cx - 1.2} ${cy + 3.5} L ${cx + 5} ${cy - 3.5}`;
    target.append(svgEl("circle", { class: "at-status-done-bg", cx, cy, r }), svgEl("path", { class: "at-status-done-stroke", d }));
  } else if (status === "blocked") {
    target.append(svgEl("circle", { class: "at-status-blocked-bg", cx, cy, r }), svgEl("text", { class: "at-status-blocked-text", x: cx, y: cy + 4, "text-anchor": "middle" }, "!"));
  } else {
    target.appendChild(svgEl("circle", { cx, cy, r: compact ? 7.5 : 9, fill: "none", stroke: "light-dark(#cbd5e1, #343b48)", "stroke-width": compact ? 1.25 : 1.5 }));
  }
}

function buildNodeElement(board: TrailBoard, node: TrailComponentNode, pos: TrailNodePosition, ui: TrailUiState, onToggleNode: (nodeId: string) => void): SVGGElement {
  const unfolded = isNodeUnfolded(board, node, ui);
  const taskCount = kidsForNode(board, node.id).length;
  const g = svgEl("g", {
    class: `at-card ${STATUS_CLS[node.status]}`, transform: `translate(${pos.nodeX} ${pos.nodeY})`,
    role: "button", tabindex: 0, "aria-expanded": String(unfolded),
    "aria-label": `${unfolded ? "Collapse" : "Unfold"} steps for ${node.title}`,
  });

  g.append(svgEl("title", {}, `${node.title} — ${node.meta}`), svgEl("rect", { class: "at-card-box", width: NODE_WIDTH, height: NODE_HEIGHT, rx: 12 }));
  if (node.col > 0) g.appendChild(svgEl("circle", { class: "at-port", cx: 0, cy: NODE_HEIGHT / 2, r: 3.5 }));
  if (node.col < 4) g.appendChild(svgEl("circle", { class: "at-port", cx: NODE_WIDTH, cy: NODE_HEIGHT / 2, r: 3.5 }));

  g.appendChild(svgEl("text", { class: "at-kicker", x: 16, y: 24 }, truncate(node.kicker, node.activeWord ? 28 : 42)));
  if (node.activeWord) g.appendChild(svgEl("text", { class: "at-active-word", x: NODE_WIDTH - 42, y: 28, "text-anchor": "end" }, node.activeWord));
  const statusG = svgEl("g");
  appendStatusBadge(statusG, node.status, NODE_WIDTH - 24, 24, false);
  g.append(statusG, svgEl("text", { class: "at-title", x: 16, y: 50 }, truncate(node.title, 34)), svgEl("text", { class: "at-meta", x: 16, y: 73 }, truncate(node.meta, 46)));

  if (node.hasBar) {
    const barW = NODE_WIDTH - 32, pct = Math.max(0, Math.min(100, node.progressPct));
    g.appendChild(svgEl("rect", { class: "at-bar-bg", x: 16, y: 88, width: barW, height: 4, rx: 2 }));
    if (pct > 0) g.appendChild(svgEl("rect", { class: "at-bar-fill", x: 16, y: 88, width: Math.max(8, (barW * pct) / 100), height: 4, rx: 2 }));
  }

  g.appendChild(svgEl("text", { class: "at-action", x: 16, y: 112 }, unfolded ? "HIDE STEPS ↑" : "SHOW STEPS ↓"));
  const footer = node.recentFiles.length > 0
    ? truncate(node.recentFiles.slice(0, 2).map((rf) => rf.file).join(", "), 26)
    : node.footerHint ?? (taskCount > 0 ? `${taskCount} ${taskCount === 1 ? "item" : "items"}` : "");
  if (footer) {
    g.appendChild(svgEl("text", { class: node.recentFiles.some((rf) => rf.editable) ? "at-hot-files" : "at-footer-hint", x: NODE_WIDTH - 16, y: 112, "text-anchor": "end" }, footer));
  }
  bindActivate(g, () => onToggleNode(node.id));
  return g;
}

function buildDetailElement(
  board: TrailBoard, node: TrailComponentNode, pos: TrailNodePosition, ui: TrailUiState,
  onJumpToDiff: (filePath: string) => void, onSelectTask?: (task: TrailTaskItem) => void,
): SVGGElement | null {
  if (pos.detailH <= 0) return null;
  const tasks = kidsForNode(board, node.id);
  const detailY = pos.nodeY + pos.nodeH + 20, centerX = pos.nodeX + pos.nodeW / 2;
  const container = svgEl("g");
  container.appendChild(svgEl("path", { class: "at-detail-tether", d: `M ${centerX} ${pos.nodeY + pos.nodeH} V ${detailY}` }));
  const cardGroup = svgEl("g", { transform: `translate(${pos.x} ${detailY})` });
  cardGroup.appendChild(svgEl("rect", { class: "at-detail-card", width: pos.detailW, height: pos.detailH, rx: 10 }));

  if (tasks.length === 0) {
    cardGroup.appendChild(svgEl("text", { class: "at-task-meta", x: 14, y: 31 }, "No step activity recorded yet."));
    container.appendChild(cardGroup);
    return container;
  }

  tasks.forEach((task, idx) => {
    const rowW = pos.detailW - 16;
    const isDiffRow = Boolean(task.editable && task.filePath);
    const cls = ["at-task-row", isDiffRow || task.inspect ? "at-clickable" : "", ui.selectedTaskId === task.id ? "at-selected" : ""].filter(Boolean).join(" ");
    const ariaLabel = isDiffRow ? `Inspect diff for ${task.filePath}` : task.inspect ? `Inspect ${task.title}` : undefined;
    const rowG = svgEl("g", { class: cls, transform: `translate(8 ${8 + idx * 44})`, ...(ariaLabel ? { role: "button", tabindex: 0, "aria-label": ariaLabel } : {}) });

    rowG.append(svgEl("title", {}, task.detail ? `${task.title}\n${task.detail}` : task.title), svgEl("rect", { class: "at-task-row-bg", width: rowW, height: 38, rx: 7 }));
    appendStatusBadge(rowG, task.status, 18, 19, true);

    const badgeText = task.badge ?? task.durationLabel ?? "";
    rowG.appendChild(svgEl("text", { class: "at-task-title", x: 34, y: 23 }, truncate(task.title, badgeText ? 28 : 40)));
    if (badgeText) {
      const pillW = Math.min(116, Math.max(44, badgeText.length * 6.5 + 14)), pillX = rowW - pillW - 8;
      rowG.append(
        svgEl("rect", { class: `at-task-pill${task.editable ? " at-diff" : task.status === "blocked" ? " at-blocked" : ""}`, x: pillX, y: 10, width: pillW, height: 18, rx: 5 }),
        svgEl("text", { class: "at-task-pill-text", x: pillX + pillW / 2, y: 22.5, "text-anchor": "middle" }, truncate(badgeText, 16)),
      );
    }
    if (isDiffRow && task.filePath) { const fp = task.filePath; bindActivate(rowG, () => onJumpToDiff(fp)); }
    else if (task.inspect && onSelectTask) bindActivate(rowG, () => onSelectTask(task));
    cardGroup.appendChild(rowG);
  });

  container.appendChild(cardGroup);
  return container;
}

const minimapFit = (layout: TrailBoardLayout) => {
  const sc = Math.min((MM_W - 12) / layout.width, (MM_H - 12) / layout.height);
  return { sc, ox: (MM_W - layout.width * sc) / 2, oy: (MM_H - layout.height * sc) / 2 };
};

export function mountAgentTrailStage(host: HTMLElement, initialCallbacks: AgentTrailCallbacks): AgentTrailController {
  ensureStyles();
  const listenerAbort = new AbortController();
  const sig = { signal: listenerAbort.signal };
  let callbacks = initialCallbacks, currentLayout: TrailBoardLayout | null = null;
  let currentZoom = 1, minZoom = 0.25, panX = 24, panY = 24, userAdjusted = false, lastZoomPct = -1;

  const root = htmlEl("div", "at-stage");
  const gridSvg = svgEl("svg", { class: "at-grid-svg", "aria-hidden": "true" });
  const defsGrid = svgEl("defs");
  const pat = svgEl("pattern", { id: "at-dot-grid", width: 24, height: 24, patternUnits: "userSpaceOnUse" });
  pat.appendChild(svgEl("circle", { class: "at-grid-dot", cx: 1, cy: 1, r: 1 }));
  defsGrid.appendChild(pat);
  gridSvg.append(defsGrid, svgEl("rect", { width: "100%", height: "100%", fill: "url(#at-dot-grid)" }));

  const viewport = htmlEl("div", "at-viewport");
  const worldSvg = svgEl("svg", { class: "at-world-svg", role: "img", "aria-label": "AgentTrail live pipeline map" });
  const worldDefs = svgEl("defs");
  worldDefs.append(
    makeArrowMarker("at-arrow-need", "light-dark(#94a3b8, #6e7681)"), makeArrowMarker("at-arrow-done", "light-dark(#1a7f37, #56d364)"),
    makeArrowMarker("at-arrow-active", "light-dark(#bf8700, #e9a23b)"), makeArrowMarker("at-arrow-blocked", "light-dark(#cf222e, #f85149)"),
  );
  const worldG = svgEl("g", { class: "at-world" });
  worldSvg.append(worldDefs, worldG);
  viewport.appendChild(worldSvg);

  const hudEl = htmlEl("div", "at-hud"), hudHead = htmlEl("div", "at-hud-head");
  const hudDot = htmlEl("span", "at-hud-dot"), hudMode = htmlEl("span", "at-hud-mode"), hudStep = htmlEl("span", "at-hud-step");
  hudHead.append(hudDot, hudMode, hudStep);
  const hudHeadline = htmlEl("div", "at-hud-headline"), hudTool = htmlEl("div", "at-hud-tool"), hudTok = htmlEl("div", "at-hud-tok");
  hudEl.append(hudHead, hudHeadline, hudTool, hudTok);

  const hintEl = htmlEl("div", "at-hint");
  for (const [k, desc] of [["click", "Inspect Step"], ["drag", "Pan"], ["Ctrl+wheel", "Zoom"]]) {
    hintEl.append(htmlEl("span", "at-hint-key", k), document.createTextNode(desc));
  }

  const minimapEl = htmlEl("div", "at-minimap");
  const minimapSvg = svgEl("svg", { width: MM_W, height: MM_H, "aria-label": "Pipeline minimap" });
  const mmNodesG = svgEl("g"), mmViewRect = svgEl("rect", { class: "at-mm-view", x: 0, y: 0, width: 40, height: 30, rx: 3 });
  minimapSvg.append(mmNodesG, mmViewRect);
  minimapEl.appendChild(minimapSvg);
  root.append(gridSvg, viewport, hudEl, hintEl, minimapEl);
  host.replaceChildren(root);

  const getStageBox = () => {
    const r = viewport.getBoundingClientRect();
    return { width: r.width > 40 ? r.width : 1120, height: r.height > 40 ? r.height : 520 };
  };

  const updateMinimapViewport = () => {
    if (!currentLayout) return;
    const box = getStageBox(), { sc, ox, oy } = minimapFit(currentLayout);
    mmViewRect.setAttribute("x", String(ox + (-panX / currentZoom) * sc));
    mmViewRect.setAttribute("y", String(oy + (-panY / currentZoom) * sc));
    mmViewRect.setAttribute("width", String(Math.max(8, (box.width / currentZoom) * sc)));
    mmViewRect.setAttribute("height", String(Math.max(8, (box.height / currentZoom) * sc)));
  };

  const updateTransform = () => {
    worldG.setAttribute("transform", `translate(${panX} ${panY}) scale(${currentZoom})`);
    updateMinimapViewport();
    const pct = Math.round(currentZoom * 100);
    if (pct !== lastZoomPct) { lastZoomPct = pct; callbacks.onZoomChange?.(pct); }
  };

  const fit = () => {
    if (!currentLayout) return;
    const box = getStageBox();
    const fitScale = Math.min((box.width - 56) / currentLayout.width, (box.height - 96) / currentLayout.height);
    minZoom = Math.max(0.18, fitScale * 0.7);
    currentZoom = Math.max(minZoom, Math.min(1.0, fitScale));
    panX = (box.width - currentLayout.width * currentZoom) / 2;
    panY = Math.max(18, (box.height - currentLayout.height * currentZoom) / 2);
    userAdjusted = false;
    updateTransform();
  };

  const zoomBy = (factor: number, origin?: { x: number; y: number }) => {
    const box = getStageBox(), pt = origin ?? { x: box.width / 2, y: box.height / 2 };
    const nextZoom = Math.max(minZoom, Math.min(1.85, currentZoom * factor));
    panX = pt.x - ((pt.x - panX) / currentZoom) * nextZoom;
    panY = pt.y - ((pt.y - panY) / currentZoom) * nextZoom;
    currentZoom = nextZoom;
    userAdjusted = true;
    updateTransform();
  };

  let drag: { id: number; sx: number; sy: number; bx: number; by: number } | null = null;
  viewport.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement | null)?.closest(".at-card, .at-task-row")) return;
    viewport.setPointerCapture?.(e.pointerId);
    viewport.classList.add("at-dragging");
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, bx: panX, by: panY };
  }, sig);
  viewport.addEventListener("pointermove", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    panX = drag.bx + (e.clientX - drag.sx);
    panY = drag.by + (e.clientY - drag.sy);
    userAdjusted = true;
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
    else { panX -= e.deltaX; panY -= e.deltaY; userAdjusted = true; updateTransform(); }
  }, { passive: false, signal: listenerAbort.signal });
  viewport.addEventListener("dblclick", (e) => {
    if (!(e.target as HTMLElement | null)?.closest(".at-card, .at-task-row")) fit();
  }, sig);
  minimapSvg.addEventListener("click", (e) => {
    if (!currentLayout) return;
    const rect = minimapSvg.getBoundingClientRect(), { sc, ox, oy } = minimapFit(currentLayout), box = getStageBox();
    panX = box.width / 2 - ((e.clientX - rect.left - ox) / sc) * currentZoom;
    panY = box.height / 2 - ((e.clientY - rect.top - oy) / sc) * currentZoom;
    userAdjusted = true;
    updateTransform();
  }, sig);

  const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => (userAdjusted ? updateMinimapViewport() : fit())) : null;
  resizeObserver?.observe(viewport);

  return {
    update: (board, ui, nextCallbacks) => {
      callbacks = nextCallbacks;
      const layout = boardLayout(board, ui);
      currentLayout = layout;
      worldG.replaceChildren(
        svgEl("rect", { class: `at-region-box${board.hud.isLive ? " at-live" : ""}`, x: 0, y: 0, width: layout.width, height: layout.height + 44, rx: 22 }),
        svgEl("text", { class: "at-region-label", x: 24, y: 30 }, `${board.project.toUpperCase()}${board.branch ? ` · ${board.branch}` : ""}${board.hud.isLive ? " · LIVE PIPELINE" : ""}`),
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
        nodesG.appendChild(buildNodeElement(board, node, p, ui, callbacks.onToggleNode));
        const detailEl = buildDetailElement(board, node, p, ui, callbacks.onJumpToDiff, callbacks.onSelectTask);
        if (detailEl) detailsG.appendChild(detailEl);
      }
      contentG.append(edgesG, detailsG, nodesG);
      worldG.appendChild(contentG);

      hudDot.className = `at-hud-dot${board.hud.isLive ? " at-live" : ""}`;
      hudMode.textContent = `Anvil · ${board.hud.mode}`;
      hudStep.textContent = `${board.hud.stepLabel} · ${board.hud.durationLabel}`;
      hudHeadline.textContent = board.hud.headline;
      hudTool.style.display = board.hud.activeToolName ? "flex" : "none";
      hudTool.textContent = board.hud.activeToolName ? (board.hud.activeToolTarget ? `${board.hud.activeToolName}: ${board.hud.activeToolTarget}` : board.hud.activeToolName) : "";
      hudTok.style.display = board.hud.tokenLabel ? "block" : "none";
      hudTok.textContent = board.hud.tokenLabel ?? "";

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
      if (!userAdjusted) fit();
      else updateTransform();
    },
    zoomBy: (f) => zoomBy(f),
    fit,
    getZoomPercent: () => Math.round(currentZoom * 100),
    destroy: () => { resizeObserver?.disconnect(); listenerAbort.abort(); host.replaceChildren(); },
  };
}
