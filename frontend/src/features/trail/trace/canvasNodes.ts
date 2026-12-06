import { isNodeUnfolded, kidsForNode, NODE_HEIGHT, NODE_WIDTH } from "./graphLayout";
import type {
  TrailBoard,
  TrailCameraState,
  TrailComponentNode,
  TrailNodePosition,
  TrailStatus,
  TrailTaskItem,
  TrailUiState,
} from "./types";

const SVG_NS = "http://www.w3.org/2000/svg";

export interface AgentTrailCallbacks {
  onToggleNode: (nodeId: string) => void;
  onSelectNode?: (node: TrailComponentNode) => void;
  onJumpToDiff: (filePath: string) => void;
  onSelectTask?: (task: TrailTaskItem) => void;
  onZoomChange?: (zoomPct: number) => void;
  onUserCameraAdjust?: () => void;
  onCameraChange?: (camera: Omit<TrailCameraState, "autoFollow">) => void;
  onMinimapAvailableChange?: (available: boolean) => void;
}

export const STATUS_CLS: Record<TrailStatus, string> = {
  active: "at-active",
  done: "at-done",
  blocked: "at-blocked",
  pending: "at-pending",
};

export const truncateLabel = (s: string, max: number): string =>
  s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1)).trimEnd()}…`;

export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | undefined> = {},
  text?: string,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined) el.setAttribute(k, String(v));
  }
  if (text !== undefined) el.textContent = text;
  return el;
}

function bindActivate(el: Element, action: (e: Event) => void): void {
  el.addEventListener("click", (e) => {
    e.stopPropagation();
    action(e);
  });
  el.addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key === "Enter" || ke.key === " ") {
      ke.preventDefault();
      ke.stopPropagation();
      action(ke);
    }
  });
}

type StatusBadgeDensity = "compact" | "default";

function appendStatusBadge(params: {
  target: SVGGElement;
  status: TrailStatus;
  cx: number;
  cy: number;
  density: StatusBadgeDensity;
}): void {
  const { target, status, cx, cy, density } = params;
  const isCompact = density === "compact";
  const r = isCompact ? 8 : 9.5;
  const rRing = isCompact ? 7.5 : 9.5;
  if (status === "active") {
    target.append(
      svgEl("circle", { class: "at-obs-track", cx, cy, r: rRing }),
      svgEl("circle", { class: "at-obs-ring", cx, cy, r: rRing }),
    );
  } else if (status === "done") {
    const d = isCompact
      ? `M ${cx - 3.5} ${cy} L ${cx - 1} ${cy + 2.5} L ${cx + 3.8} ${cy - 2.5}`
      : `M ${cx - 4.2} ${cy} L ${cx - 1.1} ${cy + 3.2} L ${cx + 4.6} ${cy - 3.2}`;
    target.append(
      svgEl("circle", { class: "at-status-done-bg", cx, cy, r }),
      svgEl("path", { class: "at-status-done-stroke", d }),
    );
  } else if (status === "blocked") {
    target.append(
      svgEl("circle", { class: "at-status-blocked-bg", cx, cy, r }),
      svgEl("text", { class: "at-status-blocked-text", x: cx, y: cy + 4, "text-anchor": "middle" }, "!"),
    );
  } else {
    target.appendChild(
      svgEl("circle", {
        cx,
        cy,
        r: isCompact ? 7.5 : 8.5,
        fill: "none",
        stroke: "light-dark(#cbd5e1, #343b48)",
        "stroke-width": isCompact ? 1.25 : 1.5,
      }),
    );
  }
}

export interface BuildNodeElementParams {
  board: TrailBoard;
  node: TrailComponentNode;
  pos: TrailNodePosition;
  ui: TrailUiState;
  callbacks: AgentTrailCallbacks;
  cachedSpinner?: SVGGElement;
}

export function buildNodeElement({
  board,
  node,
  pos,
  ui,
  callbacks,
  cachedSpinner,
}: BuildNodeElementParams): { el: SVGGElement; activeSpinner?: SVGGElement } {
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
  if (node.needs.length > 0) {
    g.appendChild(svgEl("circle", { class: "at-port", cx: 0, cy: NODE_HEIGHT / 2, r: 3.5 }));
  }
  g.appendChild(svgEl("circle", { class: "at-port", cx: NODE_WIDTH, cy: NODE_HEIGHT / 2, r: 3.5 }));

  const titleMax = node.activeWord ? (node.activeWord.length > 8 ? 22 : 28) : 32;
  g.appendChild(svgEl("text", { class: "at-title", x: 16, y: 28 }, truncateLabel(node.title, titleMax)));
  if (node.activeWord) {
    g.appendChild(
      svgEl(
        "text",
        { class: "at-active-word", x: NODE_WIDTH - 40, y: 27, "text-anchor": "end" },
        truncateLabel(node.activeWord, 16),
      ),
    );
  }

  let activeSpinner: SVGGElement | undefined;
  if (node.status === "active" && cachedSpinner) {
    activeSpinner = cachedSpinner;
    g.appendChild(cachedSpinner);
  } else {
    const statusG = svgEl("g");
    appendStatusBadge({
      target: statusG,
      status: node.status,
      cx: NODE_WIDTH - 22,
      cy: 23,
      density: "default",
    });
    if (node.status === "active") activeSpinner = statusG;
    g.appendChild(statusG);
  }

  g.appendChild(svgEl("text", { class: "at-meta", x: 16, y: 53 }, truncateLabel(node.meta, 42)));

  if (node.hasBar) {
    const barW = NODE_WIDTH - 32,
      pct = Math.max(0, Math.min(100, node.progressPct));
    g.appendChild(svgEl("rect", { class: "at-bar-bg", x: 16, y: 74, width: barW, height: 4, rx: 2 }));
    if (pct > 0) {
      g.appendChild(
        svgEl("rect", {
          class: "at-bar-fill",
          x: 16,
          y: 74,
          width: Math.max(8, (barW * pct) / 100),
          height: 4,
          rx: 2,
        }),
      );
    }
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
      svgEl(
        "text",
        { class: "at-action", x: 16, y: 101 },
        unfolded ? `세부 항목 접기 (${taskCount}) ↑` : `세부 항목 보기 (${taskCount}) ↓`,
      ),
    );
    bindActivate(toggleG, () => callbacks.onToggleNode(node.id));
    g.appendChild(toggleG);
  } else {
    g.appendChild(svgEl("text", { class: "at-action", x: 16, y: 101 }, "클릭하여 상세 보기"));
  }

  const footer =
    node.recentFiles.length > 0
      ? truncateLabel(node.recentFiles.slice(0, 2).map((rf) => rf.file).join(", "), 22)
      : (node.footerHint ?? "");
  if (footer) {
    g.appendChild(
      svgEl(
        "text",
        {
          class: node.recentFiles.some((rf) => rf.editable) ? "at-hot-files" : "at-footer-hint",
          x: NODE_WIDTH - 16,
          y: 101,
          "text-anchor": "end",
        },
        footer,
      ),
    );
  }

  bindActivate(g, () => {
    if (node.inspect && callbacks.onSelectNode) callbacks.onSelectNode(node);
    else if (taskCount > 0) callbacks.onToggleNode(node.id);
  });
  return { el: g, activeSpinner };
}

export interface BuildDetailElementParams {
  board: TrailBoard;
  node: TrailComponentNode;
  pos: TrailNodePosition;
  ui: TrailUiState;
  onJumpToDiff: (filePath: string) => void;
  onSelectTask?: (task: TrailTaskItem) => void;
}

export function buildDetailElement({
  board,
  node,
  pos,
  ui,
  onJumpToDiff,
  onSelectTask,
}: BuildDetailElementParams): SVGGElement | null {
  if (pos.detailH <= 0) return null;
  const tasks = kidsForNode(board, node.id);
  if (tasks.length === 0) return null;
  const detailY = pos.nodeY + pos.nodeH + 16,
    centerX = pos.nodeX + pos.nodeW / 2;
  const container = svgEl("g");
  container.appendChild(
    svgEl("path", { class: "at-detail-tether", d: `M ${centerX} ${pos.nodeY + pos.nodeH} V ${detailY}` }),
  );
  const cardGroup = svgEl("g", { transform: `translate(${pos.x} ${detailY})` });
  cardGroup.appendChild(
    svgEl("rect", { class: "at-detail-card", width: pos.detailW, height: pos.detailH, rx: 10 }),
  );

  tasks.forEach((task, idx) => {
    const rowW = pos.detailW - 16;
    const isDiffOnly = Boolean(task.editable && task.filePath && !task.inspect);
    const isClickable = isDiffOnly || Boolean(task.inspect) || Boolean(task.editable && task.filePath);
    const cls = [
      "at-task-row",
      isClickable ? "at-clickable" : "",
      ui.selectedTaskId === task.id ? "at-selected" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const ariaLabel = isDiffOnly
      ? `Inspect diff for ${task.filePath}`
      : task.inspect
        ? `Inspect ${task.title}`
        : undefined;
    const rowG = svgEl("g", {
      class: cls,
      transform: `translate(8 ${8 + idx * 44})`,
      ...(ariaLabel ? { role: "button", tabindex: 0, "aria-label": ariaLabel } : {}),
    });

    rowG.append(
      svgEl("title", {}, task.detail ? `${task.title}\n${task.detail}` : task.title),
      svgEl("rect", { class: "at-task-row-bg", width: rowW, height: 38, rx: 7 }),
    );
    appendStatusBadge({ target: rowG, status: task.status, cx: 18, cy: 19, density: "compact" });

    const badgeText = task.badge ?? task.durationLabel ?? "";
    rowG.appendChild(
      svgEl("text", { class: "at-task-title", x: 34, y: 23 }, truncateLabel(task.title, badgeText ? 26 : 38)),
    );
    if (badgeText) {
      const pillW = Math.min(112, Math.max(44, badgeText.length * 6.5 + 14)),
        pillX = rowW - pillW - 8;
      const pillRect = svgEl("rect", {
        class: `at-task-pill${task.editable ? " at-diff" : task.status === "blocked" ? " at-blocked" : ""}`,
        x: pillX,
        y: 10,
        width: pillW,
        height: 18,
        rx: 5,
      });
      const pillLabel = svgEl(
        "text",
        { class: "at-task-pill-text", x: pillX + pillW / 2, y: 22.5, "text-anchor": "middle" },
        truncateLabel(badgeText, 16),
      );
      if (!isDiffOnly && task.editable && task.filePath) {
        const fp = task.filePath;
        const diffHit = svgEl("g", {
          class: "at-diff-hit at-clickable",
          role: "button",
          tabindex: 0,
          "aria-label": `Inspect diff for ${fp}`,
        });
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
