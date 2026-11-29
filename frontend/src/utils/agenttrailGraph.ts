/**
 * Graph layout and Bezier edge geometry adapted from sodiumsun/agenttrail
 * (v0.4.1, MIT License, Copyright (c) 2026 Kelly Sun).
 */

export type TrailStatus = "pending" | "active" | "done" | "blocked";

export type TrailInspectPayload =
  | {
      kind: "prompt";
      turnIndex?: number;
      mode: string;
      userPrompt: string;
      checkpointId?: string | null;
    }
  | {
      kind: "reasoning";
      turnIndex: number;
      stepIndex?: number;
      thinking: string;
      assistantContent: string;
      userPrompt: string;
      inputTokens: number;
      outputTokens: number;
      durationMs: number;
      toolNames: string[];
      subagent?: string | null;
    }
  | {
      kind: "subagent";
      turnIndex: number;
      subagentType: string;
      description: string;
      argsJson: string;
      output: string;
      status: string;
      durationMs?: number | null;
      childCalls: Array<{
        id: string;
        name: string;
        status: string;
        target: string;
        argsJson: string;
        output: string;
        durationMs?: number | null;
      }>;
    }
  | {
      kind: "guardrail";
      turnIndex: number;
      guardrailKind: string;
      toolName: string;
      reason: string;
      command?: string;
      argsJson: string;
      fullOutput: string;
      durationMs?: number | null;
    }
  | {
      kind: "tool";
      turnIndex?: number;
      toolName: string;
      status: string;
      targetSummary: string;
      command?: string;
      argsJson: string;
      output: string;
      durationMs?: number | null;
      subagent?: string | null;
      filePath?: string;
      editable?: boolean;
    }
  | {
      kind: "stream_error";
      errorMessage: string;
      mode: string;
      userPrompt: string;
    };

export interface TrailRecentFile {
  file: string;
  count: number;
  editable: boolean;
}

export interface TrailTaskItem {
  id: string;
  parent: string;
  title: string;
  detail?: string;
  badge?: string;
  durationLabel?: string;
  status: TrailStatus;
  filePath?: string;
  editable?: boolean;
  inspect?: TrailInspectPayload;
}

export interface TrailComponentNode {
  id: string;
  col: number;
  kicker: string;
  title: string;
  meta: string;
  status: TrailStatus;
  activeWord?: string;
  progressPct: number;
  hasBar: boolean;
  needs: string[];
  links?: string[];
  recentFiles: TrailRecentFile[];
  footerHint?: string;
}

export interface TrailRunHud {
  isLive: boolean;
  mode: string;
  stepLabel: string;
  durationLabel: string;
  headline: string;
  activeToolName?: string;
  activeToolTarget?: string;
  tokenLabel?: string;
}

export interface TrailBoard {
  project: string;
  branch: string;
  components: TrailComponentNode[];
  tasks: TrailTaskItem[];
  hud: TrailRunHud;
}

export interface TrailUiState {
  openNodes: ReadonlySet<string>;
  closedNodes: ReadonlySet<string>;
  unfoldAll: boolean;
  selectedTaskId?: string | null;
}

export interface TrailNodePosition {
  x: number;
  y: number;
  w: number;
  h: number;
  nodeW: number;
  nodeH: number;
  nodeX: number;
  nodeY: number;
  detailW: number;
  detailH: number;
}

export interface TrailCubicCurve {
  x1: number;
  y1: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  x2: number;
  y2: number;
}

export type TrailEdgeKind = "need" | "active" | "done" | "blocked" | "link";

export interface TrailEdge {
  id: string;
  from: string;
  to: string;
  kind: TrailEdgeKind;
  arrow: boolean;
  curve: TrailCubicCurve;
}

export interface TrailBoardLayout {
  phases: TrailComponentNode[];
  byId: Record<string, TrailComponentNode>;
  pos: Record<string, TrailNodePosition>;
  width: number;
  height: number;
}

export const NODE_WIDTH = 360;
export const NODE_HEIGHT = 124;
export const DETAIL_GAP_Y = 20;
export const DETAIL_ROW_HEIGHT = 40;
export const DETAIL_ROW_GAP = 4;
export const DETAIL_PADDING_Y = 16;

export function kidsForNode(board: TrailBoard, componentId: string): TrailTaskItem[] {
  return board.tasks.filter((task) => task.parent === componentId);
}

export function isNodeUnfolded(
  _board: TrailBoard,
  node: TrailComponentNode,
  ui: TrailUiState,
): boolean {
  if (ui.openNodes.has(node.id)) return true;
  if (ui.closedNodes.has(node.id)) return false;
  if (ui.unfoldAll) return true;
  if (node.status === "blocked") return true;
  return node.status === "active";
}

export function detailHeight(
  board: TrailBoard,
  node: TrailComponentNode,
  ui: TrailUiState,
): number {
  if (!isNodeUnfolded(board, node, ui)) return 0;
  const tasks = kidsForNode(board, node.id);
  const count = tasks.length;
  if (count === 0) return 54;
  return count * DETAIL_ROW_HEIGHT + Math.max(0, count - 1) * DETAIL_ROW_GAP + DETAIL_PADDING_Y;
}

export function nodeMetrics(
  board: TrailBoard,
  node: TrailComponentNode,
  ui: TrailUiState,
): { w: number; h: number; nodeW: number; nodeH: number; detailW: number; detailH: number } {
  const unfolded = isNodeUnfolded(board, node, ui);
  if (!unfolded) {
    return {
      w: NODE_WIDTH,
      h: NODE_HEIGHT,
      nodeW: NODE_WIDTH,
      nodeH: NODE_HEIGHT,
      detailW: 0,
      detailH: 0,
    };
  }
  const dH = detailHeight(board, node, ui);
  return {
    w: NODE_WIDTH,
    h: NODE_HEIGHT + DETAIL_GAP_Y + dH,
    nodeW: NODE_WIDTH,
    nodeH: NODE_HEIGHT,
    detailW: NODE_WIDTH,
    detailH: dH,
  };
}

export function boardLayout(board: TrailBoard, ui: TrailUiState): TrailBoardLayout {
  const phases = board.components;
  const byId: Record<string, TrailComponentNode> = {};
  for (const p of phases) {
    byId[p.id] = p;
  }

  const depth: Record<string, number> = {};
  const visiting = new Set<string>();
  const getDepth = (p: TrailComponentNode): number => {
    if (depth[p.id] != null) return depth[p.id];
    if (visiting.has(p.id)) return 0;
    visiting.add(p.id);
    if (Number.isFinite(p.col)) {
      depth[p.id] = p.col;
      visiting.delete(p.id);
      return depth[p.id];
    }
    const preds = p.needs.filter((id) => Boolean(byId[id]));
    depth[p.id] = preds.length ? 1 + Math.max(...preds.map((id) => getDepth(byId[id]))) : 0;
    visiting.delete(p.id);
    return depth[p.id];
  };

  for (const p of phases) {
    getDepth(p);
  }

  const cols: Record<number, TrailComponentNode[]> = {};
  for (const p of phases) {
    const colIdx = depth[p.id];
    (cols[colIdx] ??= []).push(p);
  }

  const gx = 96;
  const gy = 40;
  const pad = 56;
  const metrics: Record<string, ReturnType<typeof nodeMetrics>> = {};
  for (const p of phases) {
    metrics[p.id] = nodeMetrics(board, p, ui);
  }

  const columnWidths: Record<number, number> = {};
  for (const [colStr, list] of Object.entries(cols)) {
    const colNum = Number(colStr);
    columnWidths[colNum] = Math.max(...list.map((p) => metrics[p.id].w), NODE_WIDTH);
  }

  const columnX: Record<number, number> = {};
  let nextX = pad;
  const sortedCols = Object.keys(cols)
    .map(Number)
    .sort((a, b) => a - b);
  for (const colNum of sortedCols) {
    columnX[colNum] = nextX;
    nextX += columnWidths[colNum] + gx;
  }

  const pos: Record<string, TrailNodePosition> = {};
  let maxBottom = pad + NODE_HEIGHT + pad;
  for (const colNum of sortedCols) {
    const list = cols[colNum];
    let nextY = pad;
    for (const p of list) {
      const size = metrics[p.id];
      const x = columnX[colNum] + (columnWidths[colNum] - size.w) / 2;
      pos[p.id] = {
        x,
        y: nextY,
        ...size,
        nodeX: x + (size.w - size.nodeW) / 2,
        nodeY: nextY,
      };
      nextY += size.h + gy;
    }
    maxBottom = Math.max(maxBottom, nextY - gy + pad);
  }

  return {
    phases,
    byId,
    pos,
    width: Math.max(nextX - gx + pad, 640),
    height: Math.max(maxBottom, 340),
  };
}

export function curveH(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  bend: number,
): TrailCubicCurve {
  return { x1, y1, ax: x1 + bend, ay: y1, bx: x2 - bend, by: y2, x2, y2 };
}

function classifyNeedEdgeKind(
  source: TrailComponentNode,
  target: TrailComponentNode,
): TrailEdgeKind {
  if (target.status === "blocked") {
    return "blocked";
  }
  if (target.status === "active" || (source.status === "active" && target.status !== "pending")) {
    return "active";
  }
  if (source.status === "active" && target.status === "pending") {
    return "active";
  }
  if (source.status === "done" && target.status === "done") {
    return "done";
  }
  return "need";
}

export function needEdge(
  source: TrailComponentNode,
  target: TrailComponentNode,
  pos: Record<string, TrailNodePosition>,
): TrailEdge {
  const a = pos[source.id];
  const c = pos[target.id];
  const x1 = a.nodeX + a.nodeW;
  const y1 = a.nodeY + a.nodeH / 2;
  const x2 = c.nodeX;
  const y2 = c.nodeY + c.nodeH / 2;
  const curve = curveH(x1, y1, x2, y2, Math.max(44, (x2 - x1) / 2));
  return {
    id: `need:${source.id}->${target.id}`,
    from: source.id,
    to: target.id,
    kind: classifyNeedEdgeKind(source, target),
    arrow: true,
    curve,
  };
}

export function linkEdge(
  aNode: TrailComponentNode,
  bNode: TrailComponentNode,
  pos: Record<string, TrailNodePosition>,
): TrailEdge {
  const A = pos[aNode.id];
  const B = pos[bNode.id];
  if (Math.abs(A.nodeX - B.nodeX) > 24) {
    const L = A.nodeX < B.nodeX ? A : B;
    const R = A.nodeX < B.nodeX ? B : A;
    const x1 = L.nodeX + L.nodeW;
    const y1 = L.nodeY + L.nodeH / 2;
    const x2 = R.nodeX;
    const y2 = R.nodeY + R.nodeH / 2;
    const mx = (x1 + x2) / 2;
    return {
      id: `link:${aNode.id}-${bNode.id}`,
      from: aNode.id,
      to: bNode.id,
      kind: "link",
      arrow: false,
      curve: { x1, y1, ax: mx, ay: y1, bx: mx, by: y2, x2, y2 },
    };
  }
  const T = A.nodeY < B.nodeY ? A : B;
  const Bt = A.nodeY < B.nodeY ? B : A;
  const x1 = T.nodeX + T.nodeW / 2;
  const y1 = T.y + T.h;
  const x2 = Bt.nodeX + Bt.nodeW / 2;
  const y2 = Bt.nodeY;
  const my = (y1 + y2) / 2;
  return {
    id: `link:${aNode.id}-${bNode.id}`,
    from: aNode.id,
    to: bNode.id,
    kind: "link",
    arrow: false,
    curve: { x1, y1, ax: x1, ay: my, bx: x2, by: my, x2, y2 },
  };
}

export function boardEdges(
  _board: TrailBoard,
  layout: TrailBoardLayout,
): TrailEdge[] {
  const { phases, byId, pos } = layout;
  const seenLinks = new Set<string>();
  const pairs: Array<[TrailComponentNode, TrailComponentNode]> = [];

  for (const p of phases) {
    for (const linkedId of p.links ?? []) {
      if (!byId[linkedId] || !pos[linkedId] || !pos[p.id]) continue;
      const key = [p.id, linkedId].sort().join("|");
      if (seenLinks.has(key)) continue;
      seenLinks.add(key);
      pairs.push([byId[linkedId], p]);
    }
  }

  return [
    ...phases.flatMap((p) =>
      p.needs
        .filter((nId) => Boolean(byId[nId] && pos[nId] && pos[p.id]))
        .map((nId) => needEdge(byId[nId], p, pos)),
    ),
    ...pairs.map(([a, b]) => linkEdge(a, b, pos)),
  ];
}
