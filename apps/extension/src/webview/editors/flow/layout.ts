import dagre from '@dagrejs/dagre';
import { FlowData, FlowDirection } from '../../format/mermaid';
import type { SizeOf } from './model';
import { route, type Rect } from './routing';

// "Tidy": a layered layout by dagre, the engine Mermaid's own flowchart
// renderer uses, so a diagram keeps roughly the shape the Markdown preview
// gives it. Only node positions are taken; edges are still routed node to
// node by `routing.ts`. Positions are view state: nothing here writes text.
//
// dagre orders each rank with a heuristic that depends on the order edges are
// added, and sometimes draws crossings that the other order avoids. So a
// diagram small enough to check is laid out twice, edges as written and
// reversed, and the drawing with fewer crossings wins; on a tie, as written.
// Crossings are counted on the edges as `routing.ts` draws them, port to port.

const RANK_GAP = 64;
const NODE_GAP = 40;
/** Rough size of an edge label, so dagre leaves room for it between ranks. */
const LABEL_CHAR_W = 7;
const LABEL_H = 20;
/** Above this many edges, one layout only: the second run and the count cost more than they save. */
const RETRY_MAX_EDGES = 300;

const RANKDIR: Record<FlowDirection, 'TB' | 'BT' | 'LR' | 'RL'> = { TD: 'TB', TB: 'TB', BT: 'BT', LR: 'LR', RL: 'RL' };

export type Point = { x: number; y: number };
type Graph = ReturnType<typeof layout>;

function layout(data: FlowData, sizeOf: SizeOf, direction: FlowDirection, reverseEdges: boolean) {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: RANKDIR[direction], nodesep: NODE_GAP, ranksep: RANK_GAP, edgesep: NODE_GAP / 2 });
  for (const n of data.nodes) {
    const { w, h } = sizeOf(n.id);
    g.setNode(n.id, { width: w, height: h });
  }
  const edges = data.edges.filter((e) => g.hasNode(e.source) && g.hasNode(e.target));
  for (const e of reverseEdges ? [...edges].reverse() : edges) {
    // Room for the label, centred on the edge (as Mermaid places it), so a route runs through its pill.
    const label = e.label ? { width: e.label.length * LABEL_CHAR_W + 16, height: LABEL_H, labelpos: 'c' } : {};
    g.setEdge(e.source, e.target, label, e.id);
  }
  dagre.layout(g);
  return g;
}

/** Whether segments ab and cd cross at a point inside both (touching or overlapping does not count). */
function cross(a: Point, b: Point, c: Point, d: Point): boolean {
  const side = (p: Point, q: Point, r: Point) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

/**
 * Crossings between the edges as drawn (port to port, see `routing.ts`),
 * ignoring pairs that share a node: they meet there anyway.
 */
function crossings(g: Graph, data: FlowData, direction: FlowDirection): number {
  const rect = (id: string): Rect => {
    const { x, y, width, height } = g.node(id);
    return { x: x - width / 2, y: y - height / 2, w: width, h: height };
  };
  const lines = data.edges
    .filter((e) => e.source !== e.target && g.hasNode(e.source) && g.hasNode(e.target))
    .map((e) => ({ e, ...route(rect(e.source), rect(e.target), direction) }));
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const p = lines[i]!, q = lines[j]!;
      const shared = [p.e.source, p.e.target].some((id) => id === q.e.source || id === q.e.target);
      if (!shared && cross(p.from, p.to, q.from, q.to)) {
        count++;
      }
    }
  }
  return count;
}

/**
 * dagre's path for one edge, kept only for an edge the plain node-to-node
 * router would draw badly: one pointing back against the direction, or one
 * spanning more than one rank. It is view state, like positions, and holds
 * while both ends stay where Tidy put them (see `edgePath.ts`).
 */
export interface EdgeRoute {
  /** Waypoints from source to target, the two border points included. */
  points: Point[];
  /** Where dagre left room for the label, for an edge that has one. */
  label?: Point;
  /** Each end's id and top-left corner when it was laid out. */
  source: { id: string; x: number; y: number };
  target: { id: string; x: number; y: number };
}

export function tidy(data: FlowData, sizeOf: SizeOf, direction: FlowDirection = data.direction): FlowData {
  return tidyWithRoutes(data, sizeOf, direction).data;
}

/** `tidy`, plus dagre's route for every edge that needs one, by edge id. */
export function tidyWithRoutes(
  data: FlowData,
  sizeOf: SizeOf,
  direction: FlowDirection = data.direction,
): { data: FlowData; routes: Map<string, EdgeRoute> } {
  if (!data.nodes.length) {
    return { data: { ...data, direction }, routes: new Map() };
  }
  let best = layout(data, sizeOf, direction, false);
  if (data.edges.length > 1 && data.edges.length <= RETRY_MAX_EDGES) {
    const first = crossings(best, data, direction);
    if (first > 0) {
      const other = layout(data, sizeOf, direction, true);
      if (crossings(other, data, direction) < first) {
        best = other;
      }
    }
  }
  const laid: FlowData = {
    ...data,
    direction,
    nodes: data.nodes.map((n) => {
      // dagre gives centres; the editors place nodes by their top-left corner.
      const { x, y, width, height } = best.node(n.id);
      return { ...n, x: Math.round(x - width / 2), y: Math.round(y - height / 2) };
    }),
  };
  return { data: laid, routes: routesFor(best, laid, direction) };
}

/** dagre's route for each edge that is not a plain step to the next rank. */
function routesFor(g: Graph, laid: FlowData, direction: FlowDirection): Map<string, EdgeRoute> {
  const horizontal = direction === 'LR' || direction === 'RL';
  const forward = direction === 'BT' || direction === 'RL' ? -1 : 1;
  // Progress along the flow of a node's centre; dagre centres every rank on one line.
  const along = (id: string) => forward * (horizontal ? g.node(id).x : g.node(id).y);
  // Rank of each node: walk the nodes in flow order, starting a new rank at each gap over 1px.
  const ranks = new Map<string, number>();
  let row = -1;
  let prev = -Infinity;
  for (const [id, v] of laid.nodes.map((n) => [n.id, along(n.id)] as const).sort((a, b) => a[1] - b[1])) {
    if (v - prev > 1) {
      row++;
      prev = v;
    }
    ranks.set(id, row);
  }
  const rank = (id: string) => ranks.get(id)!;
  const corner = new Map(laid.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));

  const routes = new Map<string, EdgeRoute>();
  for (const e of laid.edges) {
    if (e.source === e.target || !g.hasNode(e.source) || !g.hasNode(e.target)) {
      continue;
    }
    if (rank(e.target) - rank(e.source) === 1) {
      continue; // a step to the next rank: the plain router draws it well
    }
    // dagre gives every edge its points (a reversed one across a single rank
    // included), and a labelled edge the centre of the room it left for the label.
    const label = g.edge(e.source, e.target, e.id) as { points: Point[]; x: number; y: number };
    routes.set(e.id, {
      points: label.points.map((p) => ({ x: p.x, y: p.y })),
      ...(e.label ? { label: { x: label.x, y: label.y } } : {}),
      source: { id: e.source, ...corner.get(e.source)! },
      target: { id: e.target, ...corner.get(e.target)! },
    });
  }
  return routes;
}
