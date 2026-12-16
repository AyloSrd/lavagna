import dagre from '@dagrejs/dagre';
import { FlowData, FlowDirection } from '../../format/mermaid';
import type { SizeOf } from './model';

// "Tidy": a layered layout by dagre, the engine Mermaid's own flowchart
// renderer uses, so a diagram keeps roughly the shape the Markdown preview
// gives it. Only node positions are taken; edges are still routed node to
// node by `routing.ts`. Positions are view state: nothing here writes text.

const RANK_GAP = 64;
const NODE_GAP = 40;
/** Rough size of an edge label, so dagre leaves room for it between ranks. */
const LABEL_CHAR_W = 7;
const LABEL_H = 20;

const RANKDIR: Record<FlowDirection, 'TB' | 'BT' | 'LR' | 'RL'> = { TD: 'TB', TB: 'TB', BT: 'BT', LR: 'LR', RL: 'RL' };

export function tidy(data: FlowData, sizeOf: SizeOf, direction: FlowDirection = data.direction): FlowData {
  if (!data.nodes.length) {
    return { ...data, direction };
  }
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: RANKDIR[direction], nodesep: NODE_GAP, ranksep: RANK_GAP, edgesep: NODE_GAP / 2 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of data.nodes) {
    const { w, h } = sizeOf(n.id);
    g.setNode(n.id, { width: w, height: h });
  }
  for (const e of data.edges) {
    if (!g.hasNode(e.source) || !g.hasNode(e.target)) {
      continue;
    }
    const label = e.label ? { width: e.label.length * LABEL_CHAR_W + 16, height: LABEL_H } : { width: 0, height: 0 };
    g.setEdge(e.source, e.target, label, e.id);
  }
  dagre.layout(g);

  return {
    ...data,
    direction,
    nodes: data.nodes.map((n) => {
      // dagre gives centres; the editors place nodes by their top-left corner.
      const { x, y, width, height } = g.node(n.id);
      return { ...n, x: Math.round(x - width / 2), y: Math.round(y - height / 2) };
    }),
  };
}
