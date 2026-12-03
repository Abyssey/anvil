/** Sequential execution DAG layout & Bezier edge geometry for AgentTrail. */

export type TrailStatus = "pending" | "active" | "done" | "blocked";
export type TrailEdgeKind = "need" | "active" | "done" | "blocked" | "link";

export interface TrailKeyValue {
  label: string;
  value: string;
  code?: boolean;
}

export interface TrailCalledToolSummary {
  id: string;
  name: string;
  target: string;
  status: string;
  durationMs?: number | null;
  inspect?: TrailInspectPayload;
}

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
      stepTitle?: string;
      thinking: string;
      assistantContent: string;
      userPrompt: string;
      inputTokens: number;
      outputTokens: number;
      durationMs: number;
      toolNames: string[];
      calledTools?: TrailCalledToolSummary[];
      subagent?: string | null;
      isStreaming?: boolean;
    }
  | {
      kind: "subagent";
      turnIndex: number;
      subagentType: string;
      description: string;
      promptText?: string;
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
      inputItems?: TrailKeyValue[];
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
      inputItems?: TrailKeyValue[];
      diffPreview?: string;
      writtenContent?: string;
      outputLanguage?: string;
      argsJson: string;
      output: string;
      durationMs?: number | null;
      subagent?: string | null;
      filePath?: string;
      editable?: boolean;
    }
  | {
      kind: "interrupt";
      turnIndex: number;
      interruptKind: "plan_review" | "shell_approval" | "user_question";
      title: string;
      summary: string;
      command?: string | null;
      questions?: string[];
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
  band?: number;
  col: number;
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
  inspect?: TrailInspectPayload;
}

export interface TrailRunHud {
  isLive: boolean;
  isAwaitingApproval?: boolean;
  mode: string;
  stepLabel: string;
  durationLabel: string;
  headline: string;
  activeNodeId?: string | null;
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
  activeNodeId: string | null;
}

export interface TrailUiState {
  openNodes: ReadonlySet<string>;
  closedNodes: ReadonlySet<string>;
  unfoldAll: boolean;
  selectedTaskId?: string | null;
  selectedNodeId?: string | null;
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

export const NODE_WIDTH = 336;
export const NODE_HEIGHT = 114;
export const DETAIL_GAP_Y = 16;
export const DETAIL_ROW_HEIGHT = 40;
export const DETAIL_ROW_GAP = 4;
export const DETAIL_PADDING_Y = 16;

export const kidsForNode = (board: TrailBoard, componentId: string): TrailTaskItem[] =>
  board.tasks.filter((task) => task.parent === componentId);

export function isNodeUnfolded(board: TrailBoard, node: TrailComponentNode, ui: TrailUiState): boolean {
  if (ui.openNodes.has(node.id)) return true;
  if (ui.closedNodes.has(node.id)) return false;
  if (kidsForNode(board, node.id).length === 0) return false;
  return ui.unfoldAll || node.status === "blocked" || node.status === "active";
}

export function detailHeight(board: TrailBoard, node: TrailComponentNode, ui: TrailUiState): number {
  if (!isNodeUnfolded(board, node, ui)) return 0;
  const count = kidsForNode(board, node.id).length;
  return count === 0 ? 0 : count * DETAIL_ROW_HEIGHT + Math.max(0, count - 1) * DETAIL_ROW_GAP + DETAIL_PADDING_Y;
}

export function nodeMetrics(board: TrailBoard, node: TrailComponentNode, ui: TrailUiState) {
  const dH = detailHeight(board, node, ui);
  return dH === 0
    ? { w: NODE_WIDTH, h: NODE_HEIGHT, nodeW: NODE_WIDTH, nodeH: NODE_HEIGHT, detailW: 0, detailH: 0 }
    : { w: NODE_WIDTH, h: NODE_HEIGHT + DETAIL_GAP_Y + dH, nodeW: NODE_WIDTH, nodeH: NODE_HEIGHT, detailW: NODE_WIDTH, detailH: dH };
}

export function boardLayout(board: TrailBoard, ui: TrailUiState, maxColsPerRow = 0): TrailBoardLayout {
  const phases = board.components;
  const byId: Record<string, TrailComponentNode> = Object.fromEntries(phases.map((p) => [p.id, p]));
  const metrics: Record<string, ReturnType<typeof nodeMetrics>> = {};
  const bands = new Map<number, TrailComponentNode[]>();

  for (const p of phases) {
    metrics[p.id] = nodeMetrics(board, p, ui);
    const b = p.band ?? 0;
    const list = bands.get(b) ?? [];
    list.push(p);
    bands.set(b, list);
  }

  const gx = 64;
  const gy = 28;
  const rowGapY = 52;
  const bandGapY = 60;
  const pad = 40;
  const pos: Record<string, TrailNodePosition> = {};
  let bandStartY = pad;
  let maxRight = 560;

  const sortedBands = [...bands.keys()].sort((a, b) => a - b);
  for (const b of sortedBands) {
    const bandNodes = bands.get(b) ?? [];
    const cols = new Map<number, TrailComponentNode[]>();
    for (const n of bandNodes) {
      const list = cols.get(n.col) ?? [];
      list.push(n);
      cols.set(n.col, list);
    }

    const sortedCols = [...cols.keys()].sort((a, c) => a - c);
    const perRow = maxColsPerRow > 0 ? maxColsPerRow : Math.max(sortedCols.length, 1);
    let rowStartY = bandStartY;

    for (let startIdx = 0; startIdx < sortedCols.length; startIdx += perRow) {
      const rowCols = sortedCols.slice(startIdx, startIdx + perRow);
      let nextX = pad;
      let rowBottom = rowStartY + NODE_HEIGHT;
      for (const colNum of rowCols) {
        const list = cols.get(colNum) ?? [];
        const colW = Math.max(...list.map((p) => metrics[p.id].w), NODE_WIDTH);
        let nextY = rowStartY;
        for (const p of list) {
          const size = metrics[p.id];
          const x = nextX + (colW - size.w) / 2;
          pos[p.id] = { x, y: nextY, ...size, nodeX: x + (size.w - size.nodeW) / 2, nodeY: nextY };
          nextY += size.h + gy;
        }
        rowBottom = Math.max(rowBottom, nextY - gy);
        nextX += colW + gx;
      }
      maxRight = Math.max(maxRight, nextX - gx + pad);
      rowStartY = rowBottom + rowGapY;
    }
    bandStartY = (sortedCols.length > 0 ? rowStartY - rowGapY : bandStartY + NODE_HEIGHT) + bandGapY;
  }

  const totalHeight = Math.max(sortedBands.length > 0 ? bandStartY - bandGapY + pad : 260, 260);
  return { phases, byId, pos, width: maxRight, height: totalHeight };
}

export const curveH = (x1: number, y1: number, x2: number, y2: number, bend: number): TrailCubicCurve => ({
  x1, y1, ax: x1 + bend, ay: y1, bx: x2 - bend, by: y2, x2, y2,
});

export function needEdge(source: TrailComponentNode, target: TrailComponentNode, pos: Record<string, TrailNodePosition>): TrailEdge {
  const a = pos[source.id], c = pos[target.id];
  const kind: TrailEdgeKind = target.status === "blocked" ? "blocked"
    : target.status === "active" ? "active"
    : source.status === "done" && target.status === "done" ? "done" : "need";
  if (c.nodeX < a.nodeX + a.nodeW * 0.5 && c.nodeY > a.nodeY + 24) {
    const x1 = a.nodeX + a.nodeW / 2, y1 = a.y + a.h;
    const x2 = c.nodeX + c.nodeW / 2, y2 = c.nodeY;
    const my = (y1 + y2) / 2;
    return {
      id: `need:${source.id}->${target.id}`,
      from: source.id,
      to: target.id,
      kind,
      arrow: true,
      curve: { x1, y1, ax: x1, ay: my, bx: x2, by: my, x2, y2 },
    };
  }
  const x1 = a.nodeX + a.nodeW, y1 = a.nodeY + a.nodeH / 2, x2 = c.nodeX, y2 = c.nodeY + c.nodeH / 2;
  return {
    id: `need:${source.id}->${target.id}`,
    from: source.id,
    to: target.id,
    kind,
    arrow: true,
    curve: curveH(x1, y1, x2, y2, Math.max(32, Math.abs(x2 - x1) / 2)),
  };
}

export function linkEdge(aNode: TrailComponentNode, bNode: TrailComponentNode, pos: Record<string, TrailNodePosition>): TrailEdge {
  const A = pos[aNode.id], B = pos[bNode.id];
  if (Math.abs(A.nodeY - B.nodeY) > 24 && Math.abs(A.nodeX - B.nodeX) > 24) {
    const x1 = A.nodeX + A.nodeW / 2, y1 = A.y + A.h, x2 = B.nodeX + B.nodeW / 2, y2 = B.nodeY;
    const my = (y1 + y2) / 2;
    return { id: `link:${aNode.id}->${bNode.id}`, from: aNode.id, to: bNode.id, kind: "link", arrow: true, curve: { x1, y1, ax: x1, ay: my, bx: x2, by: my, x2, y2 } };
  }
  if (Math.abs(A.nodeX - B.nodeX) > 24) {
    const [L, R] = A.nodeX < B.nodeX ? [A, B] : [B, A];
    const x1 = L.nodeX + L.nodeW, y1 = L.nodeY + L.nodeH / 2, x2 = R.nodeX, y2 = R.nodeY + R.nodeH / 2, mx = (x1 + x2) / 2;
    return { id: `link:${aNode.id}-${bNode.id}`, from: aNode.id, to: bNode.id, kind: "link", arrow: false, curve: { x1, y1, ax: mx, ay: y1, bx: mx, by: y2, x2, y2 } };
  }
  const [T, Bt] = A.nodeY < B.nodeY ? [A, B] : [B, A];
  const x1 = T.nodeX + T.nodeW / 2, y1 = T.y + T.h, x2 = Bt.nodeX + Bt.nodeW / 2, y2 = Bt.nodeY, my = (y1 + y2) / 2;
  return { id: `link:${aNode.id}-${bNode.id}`, from: aNode.id, to: bNode.id, kind: "link", arrow: false, curve: { x1, y1, ax: x1, ay: my, bx: x2, by: my, x2, y2 } };
}

export function boardEdges(_board: TrailBoard, layout: TrailBoardLayout): TrailEdge[] {
  const { phases, byId, pos } = layout;
  const seen = new Set<string>();
  const links: TrailEdge[] = [];
  for (const p of phases) {
    for (const lid of p.links ?? []) {
      if (!byId[lid] || !pos[lid] || !pos[p.id]) continue;
      const key = `${lid}->${p.id}`;
      if (!seen.has(key)) { seen.add(key); links.push(linkEdge(byId[lid], p, pos)); }
    }
  }
  return [
    ...phases.flatMap((p) => p.needs.filter((n) => Boolean(byId[n] && pos[n] && pos[p.id])).map((n) => needEdge(byId[n], p, pos))),
    ...links,
  ];
}
