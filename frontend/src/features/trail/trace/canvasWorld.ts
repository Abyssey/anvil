import {
  buildDetailElement,
  buildNodeElement,
  STATUS_CLS,
  svgEl,
  truncateLabel,
  type AgentTrailCallbacks,
} from "./canvasNodes";
import { boardEdges } from "./graphLayout";
import type { TrailBoard, TrailBoardLayout, TrailEdgeKind, TrailUiState } from "./types";

export const MINIMAP_WIDTH = 164;
export const MINIMAP_HEIGHT = 98;

const EDGE_CLS: Record<TrailEdgeKind, string> = {
  active: "at-edge at-edge-active",
  done: "at-edge at-edge-done",
  blocked: "at-edge at-edge-blocked",
  link: "at-edge at-edge-link",
  need: "at-edge at-edge-need",
};

export function makeArrowMarker(id: string, color: string): SVGMarkerElement {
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

export function minimapFit(layout: TrailBoardLayout): { sc: number; ox: number; oy: number } {
  const sc = Math.min((MINIMAP_WIDTH - 12) / layout.width, (MINIMAP_HEIGHT - 12) / layout.height);
  return {
    sc,
    ox: (MINIMAP_WIDTH - layout.width * sc) / 2,
    oy: (MINIMAP_HEIGHT - layout.height * sc) / 2,
  };
}

export function renderTrailWorld(params: {
  board: TrailBoard;
  layout: TrailBoardLayout;
  ui: TrailUiState;
  callbacks: AgentTrailCallbacks;
  worldGroup: SVGGElement;
  minimapNodesGroup: SVGGElement;
  activeSpinners: Map<string, SVGGElement>;
}): void {
  const { board, layout, ui, callbacks, worldGroup, minimapNodesGroup, activeSpinners } = params;
  const nextSpinners = new Map<string, SVGGElement>();
  const regionTitle = `${board.project}${board.branch ? ` (${board.branch})` : ""}`;
  worldGroup.replaceChildren(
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

  const contentG = svgEl("g", { transform: "translate(0 44)" });
  const edgesG = svgEl("g");
  const detailsG = svgEl("g");
  const nodesG = svgEl("g");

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
    const pos = layout.pos[node.id];
    if (!pos) continue;
    const built = buildNodeElement({
      board,
      node,
      pos,
      ui,
      callbacks,
      cachedSpinner: activeSpinners.get(node.id),
    });
    if (built.activeSpinner) nextSpinners.set(node.id, built.activeSpinner);
    nodesG.appendChild(built.el);
    const detailEl = buildDetailElement({
      board,
      node,
      pos,
      ui,
      onJumpToDiff: callbacks.onJumpToDiff,
      onSelectTask: callbacks.onSelectTask,
    });
    if (detailEl) detailsG.appendChild(detailEl);
  }
  activeSpinners.clear();
  for (const [k, v] of nextSpinners) activeSpinners.set(k, v);
  contentG.append(edgesG, detailsG, nodesG);
  worldGroup.appendChild(contentG);

  minimapNodesGroup.replaceChildren();
  const { sc, ox, oy } = minimapFit(layout);
  for (const node of layout.phases) {
    const pos = layout.pos[node.id];
    if (!pos) continue;
    minimapNodesGroup.appendChild(
      svgEl("rect", {
        class: `at-mm-node ${node.status === "pending" ? "" : STATUS_CLS[node.status]}`.trim(),
        x: ox + pos.nodeX * sc,
        y: oy + pos.nodeY * sc,
        width: Math.max(4, pos.nodeW * sc),
        height: Math.max(3, pos.nodeH * sc),
        rx: 2,
      }),
    );
  }
}
