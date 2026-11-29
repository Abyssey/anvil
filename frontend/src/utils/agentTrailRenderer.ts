/**
 * Pure SVG/DOM renderer for the live AgentTrail pipeline stage.
 * Adapted from sodiumsun/agenttrail (v0.4.1, MIT License, Copyright (c) 2026 Kelly Sun).
 * Uses safe DOM construction (createElement / createElementNS / textContent — zero innerHTML).
 */

import {
  boardEdges,
  boardLayout,
  isNodeUnfolded,
  kidsForNode,
  NODE_HEIGHT,
  NODE_WIDTH,
  type TrailBoard,
  type TrailBoardLayout,
  type TrailComponentNode,
  type TrailEdge,
  type TrailEdgeKind,
  type TrailNodePosition,
  type TrailTaskItem,
  type TrailUiState,
} from "./agenttrailGraph";

const SVG_NS = "http://www.w3.org/2000/svg";
const STYLE_ID = "anvil-agenttrail-styles";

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

function truncateText(raw: string, maxChars: number): string {
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | undefined> = {},
  textContent?: string,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined) {
      el.setAttribute(k, String(v));
    }
  }
  if (textContent !== undefined) {
    el.textContent = textContent;
  }
  return el;
}

function htmlEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  textContent?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (textContent !== undefined) el.textContent = textContent;
  return el;
}

function ensureStyles(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.at-stage {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 360px;
  overflow: hidden;
  border-radius: 10px;
  background: light-dark(#fafbfc, #090b0f);
  border: 1px solid light-dark(#d8dee4, #222730);
  user-select: none;
  touch-action: none;
  font-family: var(--font-family-body, system-ui, -apple-system, sans-serif);
}
.at-grid-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.at-grid-dot {
  fill: light-dark(rgba(15, 23, 42, 0.14), rgba(255, 255, 255, 0.12));
}
.at-viewport {
  position: relative;
  width: 100%;
  height: 100%;
  cursor: grab;
  outline: none;
}
.at-viewport.at-dragging {
  cursor: grabbing;
}
.at-world-svg {
  display: block;
  width: 100%;
  height: 100%;
}
.at-region-box {
  fill: light-dark(rgba(255, 255, 255, 0.72), rgba(18, 21, 28, 0.58));
  stroke: light-dark(rgba(15, 23, 42, 0.12), rgba(255, 255, 255, 0.08));
  stroke-width: 1.5;
}
.at-region-box.at-live {
  stroke: rgba(233, 162, 59, 0.45);
}
.at-region-label {
  fill: light-dark(#64748b, #7d8590);
  font: 600 12.5px/16px var(--font-family-code, ui-monospace, monospace);
  letter-spacing: 0.06em;
}
.at-card {
  cursor: pointer;
}
.at-card:focus-visible .at-card-box {
  stroke: light-dark(#0969da, #58a6ff);
  stroke-width: 2;
}
.at-card-box {
  fill: light-dark(#ffffff, #14171f);
  stroke: light-dark(#d0d7de, #2c323d);
  stroke-width: 1.5;
  transition: stroke 160ms ease, fill 160ms ease;
}
.at-card:hover .at-card-box {
  fill: light-dark(#f6f8fa, #191d27);
  stroke: light-dark(#afb8c1, #434b5b);
}
.at-card.at-done .at-card-box {
  stroke: light-dark(rgba(26, 127, 55, 0.42), rgba(86, 211, 100, 0.36));
}
.at-card.at-active .at-card-box {
  fill: light-dark(#fffdf6, #1b1812);
  stroke: light-dark(#bf8700, #e9a23b);
  stroke-width: 1.75;
}
.at-card.at-blocked .at-card-box {
  fill: light-dark(#fff8f8, #1e1316);
  stroke: light-dark(#cf222e, #f85149);
  stroke-width: 1.65;
}
.at-port {
  fill: light-dark(#94a3b8, #484f58);
}
.at-card.at-active .at-port {
  fill: light-dark(#bf8700, #e9a23b);
}
.at-card.at-done .at-port {
  fill: light-dark(#1a7f37, #56d364);
}
.at-card.at-blocked .at-port {
  fill: light-dark(#cf222e, #f85149);
}
.at-kicker {
  fill: light-dark(#57606a, #8b949e);
  font: 500 10.5px/14px var(--font-family-code, ui-monospace, monospace);
}
.at-title {
  fill: light-dark(#1f2328, #f0f6fc);
  font: 600 14.5px/19px var(--font-family-body, system-ui, sans-serif);
}
.at-meta {
  fill: light-dark(#57606a, #9ea7b3);
  font: 400 12px/16px var(--font-family-body, system-ui, sans-serif);
}
.at-action {
  fill: light-dark(#57606a, #8b949e);
  font: 600 10.5px/14px var(--font-family-code, ui-monospace, monospace);
  letter-spacing: 0.04em;
}
.at-bar-bg {
  fill: light-dark(#eaeef2, #252b36);
}
.at-bar-fill {
  fill: light-dark(#94a3b8, #484f58);
}
.at-card.at-done .at-bar-fill {
  fill: light-dark(#1a7f37, #56d364);
}
.at-card.at-active .at-bar-fill {
  fill: light-dark(#bf8700, #e9a23b);
}
.at-card.at-blocked .at-bar-fill {
  fill: light-dark(#cf222e, #f85149);
}
.at-active-word {
  fill: light-dark(#9a6700, #e9a23b);
  font: 600 11px/14px var(--font-family-body, system-ui, sans-serif);
}
.at-hot-files {
  fill: light-dark(#9a6700, #e9a23b);
  font: 500 10.5px/14px var(--font-family-code, ui-monospace, monospace);
}
.at-footer-hint {
  fill: light-dark(#6e7781, #7d8590);
  font: 400 10.5px/14px var(--font-family-code, ui-monospace, monospace);
}
.at-status-done-bg {
  fill: light-dark(rgba(26, 127, 55, 0.14), rgba(86, 211, 100, 0.18));
}
.at-status-done-stroke {
  stroke: light-dark(#1a7f37, #56d364);
  fill: none;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.at-status-blocked-bg {
  fill: light-dark(rgba(207, 34, 46, 0.14), rgba(248, 81, 73, 0.2));
}
.at-status-blocked-text {
  fill: light-dark(#cf222e, #f85149);
  font: 700 12px/14px var(--font-family-code, monospace);
}
.at-obs-track {
  fill: none;
  stroke: light-dark(#d8dee4, #2d333d);
  stroke-width: 2;
}
.at-obs-ring {
  fill: none;
  stroke: light-dark(#bf8700, #e9a23b);
  stroke-width: 2.25;
  stroke-linecap: round;
  stroke-dasharray: 22 48;
  transform-box: fill-box;
  transform-origin: center;
  animation: at-spin 1.15s linear infinite;
}
.at-edge {
  fill: none;
  stroke-width: 1.65;
  stroke-linecap: round;
}
.at-edge-need {
  stroke: light-dark(rgba(15, 23, 42, 0.24), rgba(255, 255, 255, 0.22));
}
.at-edge-done {
  stroke: light-dark(rgba(26, 127, 55, 0.55), rgba(86, 211, 100, 0.5));
}
.at-edge-active {
  stroke: light-dark(#bf8700, #e9a23b);
  stroke-width: 2;
  stroke-dasharray: 7 6;
  animation: at-dash 1.2s linear infinite;
}
.at-edge-blocked {
  stroke: light-dark(#cf222e, #f85149);
  stroke-dasharray: 5 4;
}
.at-edge-link {
  stroke: light-dark(rgba(15, 23, 42, 0.18), rgba(255, 255, 255, 0.16));
  stroke-dasharray: 4 4;
}
.at-detail-tether {
  fill: none;
  stroke: light-dark(#afb8c1, #3b4351);
  stroke-width: 1.5;
  stroke-dasharray: 3 3;
}
.at-detail-card {
  fill: light-dark(#f6f8fa, #11141b);
  stroke: light-dark(#d0d7de, #282e39);
  stroke-width: 1.25;
}
.at-task-row-bg {
  fill: light-dark(#ffffff, #171b24);
  stroke: light-dark(#e2e8f0, #232934);
  stroke-width: 1;
}
.at-task-row.at-clickable {
  cursor: pointer;
}
.at-task-row.at-clickable:hover .at-task-row-bg,
.at-task-row.at-clickable:focus-visible .at-task-row-bg {
  fill: light-dark(#eef2ff, #1e2432);
  stroke: light-dark(#0969da, #58a6ff);
}
.at-task-row.at-selected .at-task-row-bg {
  fill: light-dark(#e0f2fe, #1d2b3f);
  stroke: light-dark(#0969da, #58a6ff);
  stroke-width: 1.5;
}
.at-task-title {
  fill: light-dark(#1f2328, #e6edf3);
  font: 500 11.5px/16px var(--font-family-code, ui-monospace, monospace);
}
.at-task-meta {
  fill: light-dark(#57606a, #8b949e);
  font: 400 10.5px/14px var(--font-family-code, ui-monospace, monospace);
}
.at-task-pill {
  fill: light-dark(#eaeef2, #222834);
}
.at-task-pill.at-diff {
  fill: light-dark(rgba(9, 105, 218, 0.12), rgba(88, 166, 255, 0.18));
}
.at-task-pill-text {
  fill: light-dark(#475569, #a5b4fc);
  font: 600 10px/12px var(--font-family-code, ui-monospace, monospace);
}
.at-task-pill.at-blocked {
  fill: light-dark(rgba(207, 34, 46, 0.14), rgba(248, 81, 73, 0.2));
}
.at-hud {
  position: absolute;
  top: 14px;
  right: 14px;
  z-index: 2;
  width: 316px;
  max-width: calc(100% - 28px);
  padding: 11px 13px;
  border-radius: 12px;
  border: 1px solid light-dark(#d0d7de, #2d333d);
  background: light-dark(rgba(255, 255, 255, 0.94), rgba(20, 23, 31, 0.94));
  box-shadow: 0 10px 28px light-dark(rgba(15, 23, 42, 0.08), rgba(0, 0, 0, 0.45));
  pointer-events: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.at-hud-head {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: light-dark(#475569, #9ea7b3);
}
.at-hud-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: light-dark(#94a3b8, #6e7681);
}
.at-hud-dot.at-live {
  background: light-dark(#1a7f37, #56d364);
  animation: at-pulse 1.5s ease-in-out infinite;
}
.at-hud-mode {
  font-weight: 600;
  color: light-dark(#1f2328, #f0f6fc);
}
.at-hud-step {
  margin-left: auto;
  font: 500 11px/14px var(--font-family-code, ui-monospace, monospace);
  font-variant-numeric: tabular-nums;
}
.at-hud-headline {
  font-size: 12.5px;
  font-weight: 600;
  color: light-dark(#1f2328, #f0f6fc);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.at-hud-tool {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font: 500 11px/15px var(--font-family-code, ui-monospace, monospace);
  color: light-dark(#9a6700, #e9a23b);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.at-hud-tok {
  font: 400 11px/14px var(--font-family-code, ui-monospace, monospace);
  color: light-dark(#57606a, #8b949e);
}
.at-hint {
  position: absolute;
  left: 14px;
  bottom: 14px;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid light-dark(#d8dee4, #252b36);
  background: light-dark(rgba(255, 255, 255, 0.9), rgba(20, 23, 31, 0.9));
  color: light-dark(#57606a, #8b949e);
  font-size: 11px;
  pointer-events: none;
}
.at-hint-key {
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid light-dark(#d0d7de, #343b48);
  background: light-dark(#f6f8fa, #1b202a);
  color: light-dark(#1f2328, #d0d7de);
  font: 600 10px/14px var(--font-family-code, ui-monospace, monospace);
}
.at-minimap {
  position: absolute;
  right: 14px;
  bottom: 14px;
  z-index: 2;
  border-radius: 10px;
  border: 1px solid light-dark(#d0d7de, #2d333d);
  background: light-dark(rgba(255, 255, 255, 0.94), rgba(20, 23, 31, 0.94));
  box-shadow: 0 8px 24px light-dark(rgba(15, 23, 42, 0.08), rgba(0, 0, 0, 0.45));
  cursor: pointer;
}
.at-minimap svg {
  display: block;
}
.at-mm-node {
  fill: light-dark(#94a3b8, #484f58);
}
.at-mm-node.at-done {
  fill: light-dark(#1a7f37, #56d364);
}
.at-mm-node.at-active {
  fill: light-dark(#bf8700, #e9a23b);
}
.at-mm-node.at-blocked {
  fill: light-dark(#cf222e, #f85149);
}
.at-mm-view {
  fill: none;
  stroke: light-dark(#0f172a, #e6edf3);
  stroke-width: 1.25;
  opacity: 0.75;
}
@keyframes at-spin {
  to { transform: rotate(360deg); }
}
@keyframes at-dash {
  to { stroke-dashoffset: -26; }
}
@keyframes at-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
@media (prefers-reduced-motion: reduce) {
  .at-obs-ring,
  .at-edge-active,
  .at-hud-dot.at-live {
    animation: none;
  }
}
`;
  document.head.appendChild(style);
}

function makeArrowMarker(id: string, color: string): SVGMarkerElement {
  const marker = svgEl("marker", {
    id,
    viewBox: "0 0 10 10",
    refX: 8.5,
    refY: 5,
    markerWidth: 6.5,
    markerHeight: 6.5,
    orient: "auto",
  });
  marker.appendChild(svgEl("path", { d: "M 0 1 L 9 5 L 0 9 z", fill: color }));
  return marker;
}

function markerForKind(kind: TrailEdgeKind): string | undefined {
  if (kind === "active") return "url(#at-arrow-active)";
  if (kind === "done") return "url(#at-arrow-done)";
  if (kind === "blocked") return "url(#at-arrow-blocked)";
  if (kind === "need") return "url(#at-arrow-need)";
  return undefined;
}

function renderStatusIcon(node: TrailComponentNode): SVGGElement {
  const g = svgEl("g");
  const cx = NODE_WIDTH - 24;
  const cy = 24;
  if (node.status === "active") {
    g.appendChild(svgEl("circle", { class: "at-obs-track", cx, cy, r: 10 }));
    g.appendChild(svgEl("circle", { class: "at-obs-ring", cx, cy, r: 10 }));
  } else if (node.status === "done") {
    g.appendChild(svgEl("circle", { class: "at-status-done-bg", cx, cy, r: 10 }));
    g.appendChild(
      svgEl("path", {
        class: "at-status-done-stroke",
        d: `M ${cx - 4.5} ${cy} L ${cx - 1.2} ${cy + 3.5} L ${cx + 5} ${cy - 3.5}`,
      }),
    );
  } else if (node.status === "blocked") {
    g.appendChild(svgEl("circle", { class: "at-status-blocked-bg", cx, cy, r: 10 }));
    g.appendChild(
      svgEl("text", { class: "at-status-blocked-text", x: cx, y: cy + 4, "text-anchor": "middle" }, "!"),
    );
  } else {
    g.appendChild(
      svgEl("circle", {
        cx,
        cy,
        r: 9,
        fill: "none",
        stroke: "light-dark(#cbd5e1, #343b48)",
        "stroke-width": 1.5,
      }),
    );
  }
  return g;
}

function buildNodeElement(
  board: TrailBoard,
  node: TrailComponentNode,
  pos: TrailNodePosition,
  ui: TrailUiState,
  onToggleNode: (nodeId: string) => void,
): SVGGElement {
  const unfolded = isNodeUnfolded(board, node, ui);
  const taskCount = kidsForNode(board, node.id).length;
  const statusClass =
    node.status === "active"
      ? "at-active"
      : node.status === "done"
        ? "at-done"
        : node.status === "blocked"
          ? "at-blocked"
          : "at-pending";

  const g = svgEl("g", {
    class: `at-card ${statusClass}`,
    transform: `translate(${pos.nodeX} ${pos.nodeY})`,
    role: "button",
    tabindex: 0,
    "aria-expanded": String(unfolded),
    "aria-label": `${unfolded ? "Collapse" : "Unfold"} steps for ${node.title}`,
  });

  g.appendChild(svgEl("title", {}, `${node.title} — ${node.meta}`));
  g.appendChild(
    svgEl("rect", {
      class: "at-card-box",
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      rx: 12,
    }),
  );
  if (node.col > 0) {
    g.appendChild(svgEl("circle", { class: "at-port", cx: 0, cy: NODE_HEIGHT / 2, r: 3.5 }));
  }
  if (node.col < 4) {
    g.appendChild(
      svgEl("circle", { class: "at-port", cx: NODE_WIDTH, cy: NODE_HEIGHT / 2, r: 3.5 }),
    );
  }

  const maxKickerChars = node.activeWord ? 28 : 42;
  g.appendChild(
    svgEl(
      "text",
      { class: "at-kicker", x: 16, y: 24 },
      truncateText(node.kicker, maxKickerChars),
    ),
  );

  if (node.activeWord) {
    g.appendChild(
      svgEl(
        "text",
        {
          class: "at-active-word",
          x: NODE_WIDTH - 42,
          y: 28,
          "text-anchor": "end",
        },
        node.activeWord,
      ),
    );
  }
  g.appendChild(renderStatusIcon(node));

  g.appendChild(
    svgEl("text", { class: "at-title", x: 16, y: 50 }, truncateText(node.title, 34)),
  );
  g.appendChild(
    svgEl("text", { class: "at-meta", x: 16, y: 73 }, truncateText(node.meta, 46)),
  );

  if (node.hasBar) {
    const barW = NODE_WIDTH - 32;
    const clampedPct = Math.max(0, Math.min(100, node.progressPct));
    g.appendChild(
      svgEl("rect", { class: "at-bar-bg", x: 16, y: 88, width: barW, height: 4, rx: 2 }),
    );
    if (clampedPct > 0) {
      g.appendChild(
        svgEl("rect", {
          class: "at-bar-fill",
          x: 16,
          y: 88,
          width: Math.max(8, (barW * clampedPct) / 100),
          height: 4,
          rx: 2,
        }),
      );
    }
  }

  g.appendChild(
    svgEl(
      "text",
      { class: "at-action", x: 16, y: 112 },
      unfolded ? "HIDE STEPS ↑" : "SHOW STEPS ↓",
    ),
  );

  const rightFooter =
    node.recentFiles.length > 0
      ? truncateText(
          node.recentFiles
            .slice(0, 2)
            .map((rf) => rf.file)
            .join(", "),
          26,
        )
      : node.footerHint ?? (taskCount > 0 ? `${taskCount} ${taskCount === 1 ? "item" : "items"}` : "");

  if (rightFooter) {
    g.appendChild(
      svgEl(
        "text",
        {
          class: node.recentFiles.some((rf) => rf.editable) ? "at-hot-files" : "at-footer-hint",
          x: NODE_WIDTH - 16,
          y: 112,
          "text-anchor": "end",
        },
        rightFooter,
      ),
    );
  }

  g.addEventListener("click", (e) => {
    e.stopPropagation();
    onToggleNode(node.id);
  });
  g.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      onToggleNode(node.id);
    }
  });

  return g;
}

function buildDetailElement(
  board: TrailBoard,
  node: TrailComponentNode,
  pos: TrailNodePosition,
  ui: TrailUiState,
  onJumpToDiff: (filePath: string) => void,
  onSelectTask?: (task: TrailTaskItem) => void,
): SVGGElement | null {
  if (pos.detailH <= 0) return null;
  const tasks: TrailTaskItem[] = kidsForNode(board, node.id);
  const detailY = pos.nodeY + pos.nodeH + 20;
  const centerX = pos.nodeX + pos.nodeW / 2;

  const container = svgEl("g");
  container.appendChild(
    svgEl("path", {
      class: "at-detail-tether",
      d: `M ${centerX} ${pos.nodeY + pos.nodeH} V ${detailY}`,
    }),
  );

  const cardGroup = svgEl("g", { transform: `translate(${pos.x} ${detailY})` });
  cardGroup.appendChild(
    svgEl("rect", {
      class: "at-detail-card",
      width: pos.detailW,
      height: pos.detailH,
      rx: 10,
    }),
  );

  if (tasks.length === 0) {
    cardGroup.appendChild(
      svgEl(
        "text",
        { class: "at-task-meta", x: 14, y: 31 },
        "No step activity recorded yet.",
      ),
    );
    container.appendChild(cardGroup);
    return container;
  }

  tasks.forEach((task, idx) => {
    const rowY = 8 + idx * 44;
    const rowW = pos.detailW - 16;
    const rowH = 38;
    const isDiffRow = Boolean(task.editable && task.filePath);
    const isInspectable = isDiffRow || Boolean(task.inspect);
    const isSelected = Boolean(ui.selectedTaskId && ui.selectedTaskId === task.id);
    const rowClasses = ["at-task-row"];
    if (isInspectable) rowClasses.push("at-clickable");
    if (isSelected) rowClasses.push("at-selected");

    const rowG = svgEl("g", {
      class: rowClasses.join(" "),
      transform: `translate(8 ${rowY})`,
      ...(isDiffRow
        ? {
            role: "button",
            tabindex: 0,
            "aria-label": `Inspect diff for ${task.filePath}`,
          }
        : task.inspect
          ? {
              role: "button",
              tabindex: 0,
              "aria-label": `Inspect ${task.title}`,
            }
          : {}),
    });

    rowG.appendChild(
      svgEl("title", {}, task.detail ? `${task.title}\n${task.detail}` : task.title),
    );
    rowG.appendChild(
      svgEl("rect", { class: "at-task-row-bg", width: rowW, height: rowH, rx: 7 }),
    );

    // Status indicator on left of task row
    if (task.status === "done") {
      rowG.appendChild(svgEl("circle", { class: "at-status-done-bg", cx: 18, cy: 19, r: 8 }));
      rowG.appendChild(
        svgEl("path", {
          class: "at-status-done-stroke",
          d: "M 14.5 19 L 17 21.5 L 21.8 16.5",
        }),
      );
    } else if (task.status === "active") {
      rowG.appendChild(svgEl("circle", { class: "at-obs-track", cx: 18, cy: 19, r: 7.5 }));
      rowG.appendChild(svgEl("circle", { class: "at-obs-ring", cx: 18, cy: 19, r: 7.5 }));
    } else if (task.status === "blocked") {
      rowG.appendChild(svgEl("circle", { class: "at-status-blocked-bg", cx: 18, cy: 19, r: 8 }));
      rowG.appendChild(
        svgEl("text", { class: "at-status-blocked-text", x: 18, y: 23, "text-anchor": "middle" }, "!"),
      );
    } else {
      rowG.appendChild(
        svgEl("circle", {
          cx: 18,
          cy: 19,
          r: 7.5,
          fill: "none",
          stroke: "light-dark(#cbd5e1, #343b48)",
          "stroke-width": 1.25,
        }),
      );
    }

    const badgeText = task.badge ?? task.durationLabel ?? "";
    const maxTitleChars = badgeText ? 28 : 40;
    rowG.appendChild(
      svgEl("text", { class: "at-task-title", x: 34, y: 23 }, truncateText(task.title, maxTitleChars)),
    );

    if (badgeText) {
      const pillW = Math.min(116, Math.max(44, badgeText.length * 6.5 + 14));
      const pillX = rowW - pillW - 8;
      rowG.appendChild(
        svgEl("rect", {
          class: `at-task-pill${task.editable ? " at-diff" : task.status === "blocked" ? " at-blocked" : ""}`,
          x: pillX,
          y: 10,
          width: pillW,
          height: 18,
          rx: 5,
        }),
      );
      rowG.appendChild(
        svgEl(
          "text",
          {
            class: "at-task-pill-text",
            x: pillX + pillW / 2,
            y: 22.5,
            "text-anchor": "middle",
          },
          truncateText(badgeText, 16),
        ),
      );
    }

    if (isDiffRow && task.filePath) {
      const filePath = task.filePath;
      const activateDiff = (e: Event) => {
        e.stopPropagation();
        onJumpToDiff(filePath);
      };
      rowG.addEventListener("click", activateDiff);
      rowG.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activateDiff(e);
        }
      });
    } else if (task.inspect && onSelectTask) {
      const activateInspect = (e: Event) => {
        e.stopPropagation();
        onSelectTask(task);
      };
      rowG.addEventListener("click", activateInspect);
      rowG.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activateInspect(e);
        }
      });
    }

    cardGroup.appendChild(rowG);
  });

  container.appendChild(cardGroup);
  return container;
}

export function mountAgentTrailStage(
  host: HTMLElement,
  initialCallbacks: AgentTrailCallbacks,
): AgentTrailController {
  ensureStyles();

  let callbacks = initialCallbacks;
  let currentBoard: TrailBoard | null = null;
  let currentLayout: TrailBoardLayout | null = null;
  let currentZoom = 1;
  let minZoom = 0.25;
  let panX = 24;
  let panY = 24;
  let userAdjusted = false;
  let lastReportedZoomPct = -1;

  const root = htmlEl("div", "at-stage");
  const gridSvg = svgEl("svg", { class: "at-grid-svg", "aria-hidden": "true" });
  const defsGrid = svgEl("defs");
  const pat = svgEl("pattern", {
    id: "at-dot-grid",
    width: 24,
    height: 24,
    patternUnits: "userSpaceOnUse",
  });
  pat.appendChild(svgEl("circle", { class: "at-grid-dot", cx: 1, cy: 1, r: 1 }));
  defsGrid.appendChild(pat);
  gridSvg.appendChild(defsGrid);
  gridSvg.appendChild(svgEl("rect", { width: "100%", height: "100%", fill: "url(#at-dot-grid)" }));

  const viewport = htmlEl("div", "at-viewport");
  const worldSvg = svgEl("svg", {
    class: "at-world-svg",
    role: "img",
    "aria-label": "AgentTrail live pipeline map",
  });
  const worldDefs = svgEl("defs");
  worldDefs.appendChild(makeArrowMarker("at-arrow-need", "light-dark(#94a3b8, #6e7681)"));
  worldDefs.appendChild(makeArrowMarker("at-arrow-done", "light-dark(#1a7f37, #56d364)"));
  worldDefs.appendChild(makeArrowMarker("at-arrow-active", "light-dark(#bf8700, #e9a23b)"));
  worldDefs.appendChild(makeArrowMarker("at-arrow-blocked", "light-dark(#cf222e, #f85149)"));
  worldSvg.appendChild(worldDefs);

  const worldG = svgEl("g", { class: "at-world" });
  worldSvg.appendChild(worldG);
  viewport.appendChild(worldSvg);

  // Top-right Live Agent Run HUD
  const hudEl = htmlEl("div", "at-hud");
  const hudHead = htmlEl("div", "at-hud-head");
  const hudDot = htmlEl("span", "at-hud-dot");
  const hudMode = htmlEl("span", "at-hud-mode");
  const hudStep = htmlEl("span", "at-hud-step");
  hudHead.append(hudDot, hudMode, hudStep);
  const hudHeadline = htmlEl("div", "at-hud-headline");
  const hudTool = htmlEl("div", "at-hud-tool");
  const hudTok = htmlEl("div", "at-hud-tok");
  hudEl.append(hudHead, hudHeadline, hudTool, hudTok);

  // Bottom-left keyboard/mouse hint
  const hintEl = htmlEl("div", "at-hint");
  const addHint = (keyText: string, desc: string) => {
    const k = htmlEl("span", "at-hint-key", keyText);
    const t = document.createTextNode(desc);
    hintEl.append(k, t);
  };
  addHint("click", "Inspect Step");
  addHint("drag", "Pan");
  addHint("Ctrl+wheel", "Zoom");

  // Bottom-right minimap
  const MM_W = 160;
  const MM_H = 96;
  const minimapEl = htmlEl("div", "at-minimap");
  const minimapSvg = svgEl("svg", { width: MM_W, height: MM_H, "aria-label": "Pipeline minimap" });
  const mmNodesG = svgEl("g");
  const mmViewRect = svgEl("rect", { class: "at-mm-view", x: 0, y: 0, width: 40, height: 30, rx: 3 });
  minimapSvg.append(mmNodesG, mmViewRect);
  minimapEl.appendChild(minimapSvg);

  root.append(gridSvg, viewport, hudEl, hintEl, minimapEl);
  host.replaceChildren(root);

  const getStageBox = (): { width: number; height: number } => {
    const r = viewport.getBoundingClientRect();
    return {
      width: r.width > 40 ? r.width : 1120,
      height: r.height > 40 ? r.height : 520,
    };
  };

  const notifyZoom = () => {
    const pct = Math.round(currentZoom * 100);
    if (pct !== lastReportedZoomPct) {
      lastReportedZoomPct = pct;
      callbacks.onZoomChange?.(pct);
    }
  };

  const updateMinimapViewport = () => {
    if (!currentLayout) return;
    const box = getStageBox();
    const sc = Math.min((MM_W - 12) / currentLayout.width, (MM_H - 12) / currentLayout.height);
    const ox = (MM_W - currentLayout.width * sc) / 2;
    const oy = (MM_H - currentLayout.height * sc) / 2;
    mmViewRect.setAttribute("x", String(ox + (-panX / currentZoom) * sc));
    mmViewRect.setAttribute("y", String(oy + (-panY / currentZoom) * sc));
    mmViewRect.setAttribute("width", String(Math.max(8, (box.width / currentZoom) * sc)));
    mmViewRect.setAttribute("height", String(Math.max(8, (box.height / currentZoom) * sc)));
  };

  const updateTransform = () => {
    worldG.setAttribute("transform", `translate(${panX} ${panY}) scale(${currentZoom})`);
    updateMinimapViewport();
    notifyZoom();
  };

  const fit = () => {
    if (!currentLayout) return;
    const box = getStageBox();
    const padX = 28;
    const padY = 48;
    const scaleX = (box.width - padX * 2) / currentLayout.width;
    const scaleY = (box.height - padY * 2) / currentLayout.height;
    minZoom = Math.max(0.18, Math.min(scaleX, scaleY) * 0.7);
    currentZoom = Math.max(minZoom, Math.min(1.0, Math.min(scaleX, scaleY)));
    panX = (box.width - currentLayout.width * currentZoom) / 2;
    panY = Math.max(18, (box.height - currentLayout.height * currentZoom) / 2);
    userAdjusted = false;
    updateTransform();
  };

  const zoomBy = (factor: number, origin?: { x: number; y: number }) => {
    const box = getStageBox();
    const pt = origin ?? { x: box.width / 2, y: box.height / 2 };
    const nextZoom = Math.max(minZoom, Math.min(1.85, currentZoom * factor));
    const wx = (pt.x - panX) / currentZoom;
    const wy = (pt.y - panY) / currentZoom;
    panX = pt.x - wx * nextZoom;
    panY = pt.y - wy * nextZoom;
    currentZoom = nextZoom;
    userAdjusted = true;
    updateTransform();
  };

  // Drag panning & wheel navigation
  let dragState: { id: number; startX: number; startY: number; basePanX: number; basePanY: number } | null =
    null;

  const onPointerDown = (e: PointerEvent) => {
    if ((e.target as HTMLElement | null)?.closest(".at-card, .at-task-row")) return;
    viewport.setPointerCapture?.(e.pointerId);
    viewport.classList.add("at-dragging");
    dragState = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      basePanX: panX,
      basePanY: panY,
    };
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!dragState || dragState.id !== e.pointerId) return;
    panX = dragState.basePanX + (e.clientX - dragState.startX);
    panY = dragState.basePanY + (e.clientY - dragState.startY);
    userAdjusted = true;
    updateTransform();
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!dragState || dragState.id !== e.pointerId) return;
    viewport.releasePointerCapture?.(e.pointerId);
    viewport.classList.remove("at-dragging");
    dragState = null;
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const rect = viewport.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      zoomBy(e.deltaY < 0 ? 1.1 : 0.9, { x: e.clientX - rect.left, y: e.clientY - rect.top });
    } else {
      panX -= e.deltaX;
      panY -= e.deltaY;
      userAdjusted = true;
      updateTransform();
    }
  };

  const onDblClick = (e: MouseEvent) => {
    if ((e.target as HTMLElement | null)?.closest(".at-card, .at-task-row")) return;
    fit();
  };

  const onMinimapClick = (e: MouseEvent) => {
    if (!currentLayout) return;
    const rect = minimapSvg.getBoundingClientRect();
    const sc = Math.min((MM_W - 12) / currentLayout.width, (MM_H - 12) / currentLayout.height);
    const ox = (MM_W - currentLayout.width * sc) / 2;
    const oy = (MM_H - currentLayout.height * sc) / 2;
    const wx = (e.clientX - rect.left - ox) / sc;
    const wy = (e.clientY - rect.top - oy) / sc;
    const box = getStageBox();
    panX = box.width / 2 - wx * currentZoom;
    panY = box.height / 2 - wy * currentZoom;
    userAdjusted = true;
    updateTransform();
  };

  viewport.addEventListener("pointerdown", onPointerDown);
  viewport.addEventListener("pointermove", onPointerMove);
  viewport.addEventListener("pointerup", onPointerUp);
  viewport.addEventListener("pointercancel", onPointerUp);
  viewport.addEventListener("wheel", onWheel, { passive: false });
  viewport.addEventListener("dblclick", onDblClick);
  minimapSvg.addEventListener("click", onMinimapClick);

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          if (!userAdjusted) {
            fit();
          } else {
            updateMinimapViewport();
          }
        })
      : null;
  resizeObserver?.observe(viewport);

  const update = (board: TrailBoard, ui: TrailUiState, nextCallbacks: AgentTrailCallbacks) => {
    callbacks = nextCallbacks;
    currentBoard = board;
    const layout = boardLayout(board, ui);
    currentLayout = layout;
    const edges: TrailEdge[] = boardEdges(board, layout);

    worldG.replaceChildren();
    worldG.appendChild(
      svgEl("rect", {
        class: `at-region-box${board.hud.isLive ? " at-live" : ""}`,
        x: 0,
        y: 0,
        width: layout.width,
        height: layout.height + 44,
        rx: 22,
      }),
    );

    const headerTitle = `${board.project.toUpperCase()}${
      board.branch ? ` · ${board.branch}` : ""
    }${board.hud.isLive ? " · LIVE PIPELINE" : ""}`;
    worldG.appendChild(svgEl("text", { class: "at-region-label", x: 24, y: 30 }, headerTitle));

    const contentG = svgEl("g", { transform: "translate(0 44)" });
    const edgesG = svgEl("g");
    for (const edge of edges) {
      const { x1, y1, ax, ay, bx, by, x2, y2 } = edge.curve;
      const cls =
        edge.kind === "active"
          ? "at-edge at-edge-active"
          : edge.kind === "done"
            ? "at-edge at-edge-done"
            : edge.kind === "blocked"
              ? "at-edge at-edge-blocked"
              : edge.kind === "link"
                ? "at-edge at-edge-link"
                : "at-edge at-edge-need";
      const markerEnd = edge.arrow ? markerForKind(edge.kind) : undefined;
      edgesG.appendChild(
        svgEl("path", {
          class: cls,
          d: `M ${x1} ${y1} C ${ax} ${ay} ${bx} ${by} ${x2} ${y2}`,
          "marker-end": markerEnd,
        }),
      );
    }

    const detailsG = svgEl("g");
    const nodesG = svgEl("g");
    for (const node of layout.phases) {
      const pos = layout.pos[node.id];
      if (!pos) continue;
      nodesG.appendChild(buildNodeElement(board, node, pos, ui, callbacks.onToggleNode));
      const detailEl = buildDetailElement(
        board,
        node,
        pos,
        ui,
        callbacks.onJumpToDiff,
        callbacks.onSelectTask,
      );
      if (detailEl) {
        detailsG.appendChild(detailEl);
      }
    }

    contentG.append(edgesG, detailsG, nodesG);
    worldG.appendChild(contentG);

    // Update HUD
    hudDot.className = `at-hud-dot${board.hud.isLive ? " at-live" : ""}`;
    hudMode.textContent = `Anvil · ${board.hud.mode}`;
    hudStep.textContent = `${board.hud.stepLabel} · ${board.hud.durationLabel}`;
    hudHeadline.textContent = board.hud.headline;
    if (board.hud.activeToolName) {
      hudTool.style.display = "flex";
      hudTool.textContent = board.hud.activeToolTarget
        ? `${board.hud.activeToolName}: ${board.hud.activeToolTarget}`
        : board.hud.activeToolName;
    } else {
      hudTool.style.display = "none";
      hudTool.textContent = "";
    }
    if (board.hud.tokenLabel) {
      hudTok.style.display = "block";
      hudTok.textContent = board.hud.tokenLabel;
    } else {
      hudTok.style.display = "none";
      hudTok.textContent = "";
    }

    // Update Minimap
    mmNodesG.replaceChildren();
    const sc = Math.min((MM_W - 12) / layout.width, (MM_H - 12) / layout.height);
    const ox = (MM_W - layout.width * sc) / 2;
    const oy = (MM_H - layout.height * sc) / 2;
    for (const node of layout.phases) {
      const p = layout.pos[node.id];
      if (!p) continue;
      const stCls =
        node.status === "active"
          ? "at-active"
          : node.status === "done"
            ? "at-done"
            : node.status === "blocked"
              ? "at-blocked"
              : "";
      mmNodesG.appendChild(
        svgEl("rect", {
          class: `at-mm-node ${stCls}`.trim(),
          x: ox + p.nodeX * sc,
          y: oy + p.nodeY * sc,
          width: Math.max(4, p.nodeW * sc),
          height: Math.max(3, p.nodeH * sc),
          rx: 2,
        }),
      );
    }

    if (!userAdjusted) {
      fit();
    } else {
      updateTransform();
    }
  };

  return {
    update,
    zoomBy: (factor) => zoomBy(factor),
    fit,
    getZoomPercent: () => Math.round(currentZoom * 100),
    destroy: () => {
      resizeObserver?.disconnect();
      viewport.removeEventListener("pointerdown", onPointerDown);
      viewport.removeEventListener("pointermove", onPointerMove);
      viewport.removeEventListener("pointerup", onPointerUp);
      viewport.removeEventListener("pointercancel", onPointerUp);
      viewport.removeEventListener("wheel", onWheel);
      viewport.removeEventListener("dblclick", onDblClick);
      minimapSvg.removeEventListener("click", onMinimapClick);
      if (currentBoard) {
        currentBoard = null;
      }
      host.replaceChildren();
    },
  };
}
