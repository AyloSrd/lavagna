// Oracle: the "Tidy" layout of flowcharts and ER diagrams (webview/editors/flow/layout.ts, dagre).
// Authority: the header comment and constants of layout.ts (RANK_GAP 64, NODE_GAP 40, a label is
// LABEL_H 20 tall and length * 7 + 16 wide) and the PR that moved Tidy to dagre (#46).
//
// SAFETY LAWS, any graph (cycles, self-loops, repeated and dangling edges, ids like __proto__):
//  K1 keep: same nodes in the same order with the same ids, labels and shapes, the same edges, the
//     requested direction. Never throws, never mutates its input. An empty graph stays empty.
//  K2 place: every node gets integer x and y (its top-left corner).
//  K3 apart: no two nodes overlap, with each node's own size (1px of rounding slack).
//  K4 flow: in an acyclic graph every edge's target sits wholly past its source along the
//     direction (TD/TB down, BT up, LR right, RL left).
//  K5 stable: the same input gives the same output twice; TD lays out exactly as TB.
//  K6 dangling: an edge to a node that does not exist changes no position.
//
// QUALITY LAWS, proper layered DAGs (every edge joins consecutive layers, every node past the
// first layer has a parent in the layer above):
//  Q1 tight: every node sits in its own layer's rank, so a side input sits beside the node it
//     feeds, never pulled up to the top row.
//  Q2 rank gap: between two consecutive ranks, the space from the thickest node of one to the
//     thickest of the next is exactly RANK_GAP, plus the extent along the flow of the largest
//     label on an edge between them (LABEL_H for TD/TB/BT, the label's width for LR/RL).
//  Q3 spacing: neighbours in a rank are at least NODE_GAP apart.
//  Q4 star: one parent whose children are all unlabelled leaves: the children are packed exactly
//     NODE_GAP apart.
//  Q5 path: a single unlabelled chain is drawn as one straight line.
//  Q6 crossings: an unlabelled graph is drawn with no more edge crossings than dagre gives it with
//     its edges added as written or reversed, whichever is fewer (layout.ts header comment).
//     Crossings are counted on the edges as drawn: straight lines between the ports routing.ts picks.
//  Q7 choice: an unlabelled graph is laid out exactly as dagre lays it out with its edges as
//     written, unless the reversed order draws strictly fewer crossings; then exactly as that.
// LIMITS: Q6 is not "the fewest crossings possible": dagre's ordering is a heuristic (measured on
// small layered graphs: 5.7% still have avoidable crossings, 1.2% where none were needed). Q6 is
// judged on unlabelled graphs, and the drawn edge is taken as straight though the editor curves
// it. Rounding to whole pixels could in principle flip a near-touch. No claim about edge routing
// (routing.ts) or exact coordinates beyond the laws. Graphs: <= 7 nodes (safety), <= 4 layers of
// <= 3 (quality).
import fc from 'fast-check';
import dagre from '@dagrejs/dagre';
import { differs, oracleProperty, pass, violation, type Observation } from '@tanstack/oracles';
import { SHAPE_LABELS, type FlowData, type FlowDirection, type FlowEdge, type MermaidShape } from '../../webview/format/mermaid';
import { tidy, tidyWithRoutes, type EdgeRoute } from '../../webview/editors/flow/layout';
import { midpoint, roundedPath, routedPath, withRoutes } from '../../webview/editors/flow/edgePath';
import { clipToOutline, outlineOf, POLYGONS, polygonPoints } from '../../webview/editors/flow/outline';
import { route, type Rect } from '../../webview/editors/flow/routing';

type Size = { w: number; h: number };
const DIRS: FlowDirection[] = ['TD', 'TB', 'BT', 'LR', 'RL'];
const LABELS = ['', 'yes', 'a fairly long label', '😀'];
const plain = (v: unknown) => JSON.parse(JSON.stringify(v ?? null));
// A production throw is an observation, so a law (not a crash) judges it.
const attempt = (f: () => unknown) => { try { return plain(f()); } catch (e) { return { threw: String(e) }; } };
const value = (o: ReadonlyArray<Observation>, cp: string) => o.find((x) => x.checkpoint === cp)?.value;
const isLayout = (v: unknown): v is FlowData =>
  !!v && typeof v === 'object' && Array.isArray((v as FlowData).nodes) && Array.isArray((v as FlowData).edges) &&
  (v as FlowData).nodes.every((n) => !!n && typeof n === 'object');
const unusable = (cp: string, v: unknown) => violation(cp, `tidy gave ${JSON.stringify(v)?.slice(0, 120)}`, 'K1');

// ==== safety ==================================================================================
interface Hist {
  ids: string[];
  sizes: Size[];
  dag: boolean;
  edges: { a: number; b: number; label: string }[];
  dangling: boolean;
}
interface Plan { data: FlowData; clean: FlowData; sizes: Map<string, Size>; dag: boolean }

// Ids a mermaid flowchart accepts ([A-Za-z0-9_]+), including names that collide with
// Object.prototype, which a layout library keying plain objects by id would trip over.
const ID = fc.oneof(
  fc.constantFrom('a', 'b', 'c', 'n1', '_', '0', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'),
  fc.stringMatching(/^[A-Za-z0-9_]{1,4}$/),
);
const histArb: fc.Arbitrary<Hist> = fc.uniqueArray(ID, { maxLength: 7 }).chain((ids) =>
  fc.record({
    ids: fc.constant(ids),
    sizes: fc.array(fc.record({ w: fc.integer({ min: 20, max: 300 }), h: fc.integer({ min: 20, max: 200 }) }), { minLength: ids.length, maxLength: ids.length }),
    dag: fc.boolean(),
    edges: ids.length
      ? fc.array(fc.record({ a: fc.nat(ids.length - 1), b: fc.nat(ids.length - 1), label: fc.constantFrom(...LABELS) }), { maxLength: 10 })
      : fc.constant([]),
    dangling: fc.boolean(),
  }),
);

const resolve = (h: Hist): Plan => {
  // In a DAG history every edge points from a lower index to a higher one; otherwise anything goes.
  const pairs = h.dag ? h.edges.filter((e) => e.a < e.b) : h.edges;
  const edges: FlowEdge[] = pairs.map((e, i) => ({
    id: `e${i}`, source: h.ids[e.a]!, target: h.ids[e.b]!, stroke: 'normal', arrow: 'point', ...(e.label ? { label: e.label } : {}),
  }));
  const nodes = h.ids.map((id) => ({ id, shape: 'square' as const, label: `L ${id}`, x: 0, y: 0 }));
  const clean: FlowData = { direction: 'TD', nodes, edges };
  const dangle: FlowEdge[] = h.dangling && h.ids.length
    ? [{ id: 'dangle', source: h.ids[0]!, target: 'gone', stroke: 'normal', arrow: 'point', label: 'a fairly long label' }]
    : [];
  return { data: { ...clean, edges: [...edges, ...dangle] }, clean, sizes: new Map(h.ids.map((id, i) => [id, h.sizes[i]!])), dag: h.dag };
};

oracleProperty({
  id: 'flow tidy layout',
  law: { statement: 'K1 to K6 in the file header.', authority: 'layout.ts header comment; the dagre PR (#46)', limits: 'See LIMITS in the file header.' },
  owns: ['src/webview/editors/flow/layout.ts'],
  work: { ratio: 1.0 }, // the empty-graph shortcut and the crossing count's loop bounds exist only for speed
  histories: { arbitrary: histArb, runs: 400, fixedSeeds: [1, 2] },
  resolve,
  model: (p) => ({
    nodes: p.data.nodes.map((n) => [n.id, n.label, n.shape]),
    edges: plain(p.data.edges),
    input: plain(p.data),
  }),
  driver: (p, observe) => {
    const sizeOf = (id: string) => p.sizes.get(id) ?? { w: 140, h: 44 };
    // One history covers every direction; the plan's own direction is TD.
    for (const d of DIRS) {
      observe(d, attempt(() => tidy(p.data, sizeOf, d)));
    }
    observe('again', attempt(() => tidy(p.data, sizeOf, 'TD')));
    observe('clean', attempt(() => tidy(p.clean, sizeOf, 'TD')));
    observe('input', plain(p.data));
  },
  check: (p, obs, e) => {
    const input = differs('input', 'K1', value(obs, 'input'), e.input);
    if (input) {return input;}
    for (const d of DIRS) {
      const out = value(obs, d);
      if (!isLayout(out)) {return unusable(d, out);}
      const kept =
        differs(d, 'K1', out.nodes.map((n) => [n.id, n.label, n.shape]), e.nodes) ??
        differs(d, 'K1', out.edges, e.edges) ??
        differs(d, 'K1', out.direction, d);
      if (kept) {return kept;}
      for (const n of out.nodes) {
        if (!Number.isInteger(n.x) || !Number.isInteger(n.y)) {return violation(d, `${n.id} at (${n.x}, ${n.y})`, 'K2');}
      }
      const box = new Map(out.nodes.map((n) => [n.id, { x: n.x, y: n.y, ...p.sizes.get(n.id)! }]));
      const ids = out.nodes.map((n) => n.id);
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const a = box.get(ids[i]!)!, b = box.get(ids[j]!)!;
          const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
          const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
          if (ox > 1 && oy > 1) {return violation(d, `${ids[i]} and ${ids[j]} overlap by ${ox}x${oy}`, 'K3', { actual: [a, b], expected: 'disjoint' });}
        }
      }
      if (p.dag) {
        for (const ed of out.edges) {
          const s = box.get(ed.source), t = box.get(ed.target);
          if (!s || !t || ed.source === ed.target) {continue;}
          const past =
            d === 'TD' || d === 'TB' ? t.y >= s.y + s.h - 1 :
              d === 'BT' ? t.y + t.h <= s.y + 1 :
                d === 'LR' ? t.x >= s.x + s.w - 1 :
                  t.x + t.w <= s.x + 1;
          if (!past) {return violation(d, `edge ${ed.source} -> ${ed.target} does not run ${d}`, 'K4', { actual: { source: s, target: t }, expected: `target past source along ${d}` });}
        }
      }
    }
    const td = value(obs, 'TD') as FlowData, tb = value(obs, 'TB') as FlowData, clean = value(obs, 'clean');
    if (!isLayout(clean)) {return unusable('clean', clean);}
    return (
      differs('again', 'K5', value(obs, 'again'), td) ??
      differs('TB', 'K5', tb.nodes, td.nodes) ??
      differs('clean', 'K6', td.nodes, clean.nodes) ??
      pass
    );
  },
  calibrations: [
    {
      name: 'second node dropped onto the first',
      law: 'K3',
      corrupt: (t) => {
        const td = value(t, 'TD') as FlowData;
        if (!isLayout(td) || td.nodes.length < 2) {return undefined;}
        const nodes = td.nodes.map((n, i) => (i === 1 ? { ...n, x: td.nodes[0]!.x, y: td.nodes[0]!.y } : n));
        return t.map((o) => (o.checkpoint === 'TD' ? { ...o, value: { ...td, nodes } } : o));
      },
    },
    {
      name: 'every node on one row',
      law: 'K4',
      corrupt: (t, p) => {
        const td = value(t, 'TD') as FlowData;
        if (!p.dag || !isLayout(td) || !td.edges.some((e) => e.target !== 'gone' && e.source !== e.target)) {return undefined;}
        const nodes = td.nodes.map((n, i) => ({ ...n, x: i * 1000, y: 0 }));
        return t.map((o) => (o.checkpoint === 'TD' ? { ...o, value: { ...td, nodes } } : o));
      },
    },
  ],
});

// ==== quality =================================================================================
interface Layered {
  counts: number[]; // nodes per layer
  parents: number[][]; // per node: indexes (modulo the layer above's size) of its parents; layer 0 ignores it
  labels: number[]; // per edge, an index into LABELS
  w: number[];
  h: number[];
  direction: FlowDirection;
}
interface QPlan { data: FlowData; layer: number[]; sizes: Size[]; direction: FlowDirection }

const MAXN = 12; // 4 layers of 3
const layeredArb: fc.Arbitrary<Layered> = fc.record({
  counts: fc.array(fc.integer({ min: 1, max: 3 }), { minLength: 1, maxLength: 4 }),
  // Per node: which nodes of the layer above feed it (taken modulo that layer's size).
  parents: fc.array(fc.uniqueArray(fc.nat(2), { minLength: 1, maxLength: 3 }), { minLength: MAXN, maxLength: MAXN }),
  labels: fc.array(fc.nat(LABELS.length - 1), { maxLength: 12 }),
  w: fc.array(fc.integer({ min: 30, max: 220 }), { minLength: MAXN, maxLength: MAXN }),
  h: fc.array(fc.integer({ min: 20, max: 120 }), { minLength: MAXN, maxLength: MAXN }),
  direction: fc.constantFrom(...DIRS),
});

const qResolve = (h: Layered): QPlan => {
  const layer = h.counts.flatMap((c, l) => Array<number>(c).fill(l));
  const first = h.counts.map((_, l) => h.counts.slice(0, l).reduce((a, b) => a + b, 0));
  const ids = layer.map((_, i) => `n${i}`);
  const edges: FlowEdge[] = [];
  layer.forEach((l, i) => {
    if (l === 0) {return;}
    for (const p of new Set(h.parents[i]!.map((x) => x % h.counts[l - 1]!))) {
      const label = LABELS[h.labels[edges.length] ?? 0]!;
      edges.push({ id: `e${edges.length}`, source: ids[first[l - 1]! + p]!, target: ids[i]!, stroke: 'normal', arrow: 'point', ...(label ? { label } : {}) });
    }
  });
  return {
    data: { direction: h.direction, nodes: ids.map((id) => ({ id, shape: 'square', label: id, x: 0, y: 0 })), edges },
    layer,
    sizes: layer.map((_, i) => ({ w: h.w[i]!, h: h.h[i]! })),
    direction: h.direction,
  };
};

const horizontal = (d: FlowDirection) => d === 'LR' || d === 'RL';
/** Space a label takes along the flow: its height top-down, its width left-right. */
const labelExtent = (label: string | undefined, d: FlowDirection) => (!label ? 0 : horizontal(d) ? label.length * 7 + 16 : 20);
const shapeOf = (p: QPlan) => {
  const idx = (id: string) => Number(id.slice(1));
  const outs = (i: number) => p.data.edges.filter((e) => idx(e.source) === i).length;
  const ins = (i: number) => p.data.edges.filter((e) => idx(e.target) === i).length;
  const unlabelled = p.data.edges.every((e) => !e.label);
  const star = unlabelled && p.layer.length >= 3 && p.layer.filter((l) => l === 0).length === 1 && Math.max(...p.layer) === 1 && p.data.edges.length === p.layer.length - 1;
  const path = unlabelled && p.layer.length >= 2 && p.layer.every((_, i) => outs(i) <= 1 && ins(i) <= 1) && p.data.edges.length === p.layer.length - 1;
  return { star, path, labelled: !unlabelled, crossing: unlabelled && p.data.edges.length >= 2 };
};

/** Edge crossings as drawn: each edge a straight line between the ports `route` picks; pairs that share a node are skipped. */
function drawnCrossings(p: QPlan, box: (i: number) => Rect): number {
  const idx = (id: string) => Number(id.slice(1));
  const lines = p.data.edges.map((e) => ({ a: idx(e.source), b: idx(e.target), ...route(box(idx(e.source)), box(idx(e.target)), p.direction) }));
  const turn = (o: { x: number; y: number }, q: { x: number; y: number }, r: { x: number; y: number }) => Math.sign((q.x - o.x) * (r.y - o.y) - (q.y - o.y) * (r.x - o.x));
  let c = 0;
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const s = lines[i]!, t = lines[j]!;
      if ([s.a, s.b].some((k) => k === t.a || k === t.b)) {continue;}
      if (turn(s.from, s.to, t.from) * turn(s.from, s.to, t.to) < 0 && turn(t.from, t.to, s.from) * turn(t.from, t.to, s.to) < 0) {c++;}
    }
  }
  return c;
}
/** Reference: dagre itself, with Tidy's spacing, edges added as written or reversed. */
function dagreLayout(p: QPlan, reverse: boolean) {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: { TD: 'TB', TB: 'TB', BT: 'BT', LR: 'LR', RL: 'RL' }[p.direction], nodesep: 40, ranksep: 64, edgesep: 20 });
  p.data.nodes.forEach((n, i) => g.setNode(n.id, { width: p.sizes[i]!.w, height: p.sizes[i]!.h }));
  const es = reverse ? [...p.data.edges].reverse() : p.data.edges;
  for (const e of es) {g.setEdge(e.source, e.target, {}, e.id);}
  dagre.layout(g);
  const box = (i: number): Rect => { const { x, y, width, height } = g.node(`n${i}`); return { x: x - width / 2, y: y - height / 2, w: width, h: height }; };
  return { crossings: drawnCrossings(p, box), corners: p.layer.map((_, i) => ({ x: Math.round(box(i).x), y: Math.round(box(i).y) })) };
}
const reference = (p: QPlan) => {
  if (shapeOf(p).labelled) {return null;}
  const written = dagreLayout(p, false), reversed = dagreLayout(p, true);
  return { fewest: Math.min(written.crossings, reversed.crossings), chosen: reversed.crossings < written.crossings ? reversed.corners : written.corners };
};
const fewestCrossings = (p: QPlan) => reference(p)?.fewest ?? null;

const qStates = ['star', 'path', 'labelled', 'crossing'];
const fill = <T>(xs: T[], pad: T) => [...xs, ...Array<T>(MAXN - xs.length).fill(pad)];
const built = (name: string, enters: string, f: Partial<Layered>) => ({
  name, enters: [enters],
  build: (g: Layered): Layered => ({ ...g, labels: [], ...f, parents: fill(f.parents ?? [], [0]), w: fill(f.w ?? [], 100), h: fill(f.h ?? [], 40) }),
});

oracleProperty({
  id: 'flow tidy layout quality',
  law: { statement: 'Q1 to Q5 in the file header.', authority: 'layout.ts constants and header comment; the dagre PR (#46)', limits: 'See LIMITS in the file header: no claim about crossings.' },
  owns: ['src/webview/editors/flow/layout.ts'],
  histories: {
    arbitrary: layeredArb,
    states: qStates,
    runs: 400,
    fixedSeeds: [1, 2],
    constructed: [
      built('one parent, three leaves of different widths', 'star', { counts: [1, 3], parents: [[0], [0], [0], [0]], w: [100, 40, 200, 70], h: [40, 40, 60, 30] }),
      built('a chain of four', 'path', { counts: [1, 1, 1, 1], parents: [[0], [0], [0], [0]], w: [100, 40, 200, 70], h: [40, 90, 60, 30] }),
      // dagre alone draws one crossing here with the edges as written, none with them reversed.
      built('two sources sharing a child', 'crossing', { counts: [2, 3], parents: [[0], [0], [0], [1], [0, 1]], w: [100, 100, 100, 100, 100], h: [40, 40, 40, 40, 40], direction: 'TD' }),
      built('a labelled edge left to right', 'labelled', { counts: [1, 1], parents: [[0], [0]], labels: [2], w: [100, 100], h: [40, 40], direction: 'LR' }),
    ],
  },
  resolve: qResolve,
  reached: (p) => Object.entries(shapeOf(p)).filter(([, v]) => v).map(([k]) => k),
  model: (p) => {
    // Owed gap after each rank: RANK_GAP plus the largest label between it and the next.
    const layers = Math.max(...p.layer) + 1;
    const gaps = Array.from({ length: layers - 1 }, (_, r) =>
      64 + Math.max(0, ...p.data.edges.filter((e) => p.layer[Number(e.source.slice(1))] === r).map((e) => labelExtent(e.label, p.direction))));
    return { gaps, ...shapeOf(p), reference: reference(p) };
  },
  driver: (p, observe) => {
    observe('laid', attempt(() => tidy(p.data, (id) => p.sizes[Number(id.slice(1))]!, p.direction)));
  },
  check: (p, obs, e) => {
    const out = value(obs, 'laid');
    if (!isLayout(out)) {return unusable('laid', out);}
    const H = horizontal(p.direction);
    const n = p.layer.length;
    const along = (i: number) => (H ? out.nodes[i]!.x + p.sizes[i]!.w / 2 : out.nodes[i]!.y + p.sizes[i]!.h / 2);
    const across = (i: number) => (H ? out.nodes[i]!.y + p.sizes[i]!.h / 2 : out.nodes[i]!.x + p.sizes[i]!.w / 2);
    const thick = (i: number) => (H ? p.sizes[i]!.w : p.sizes[i]!.h);
    const span = (i: number) => (H ? p.sizes[i]!.h : p.sizes[i]!.w);
    const forward = p.direction === 'TD' || p.direction === 'TB' || p.direction === 'LR' ? 1 : -1;
    // Ranks are the distinct node centres along the flow (dagre centres each rank on one line;
    // rounding the top-left corner moves a centre by at most half a pixel).
    const centres: number[] = [];
    for (const c of Array.from({ length: n }, (_, i) => forward * along(i)).sort((a, b) => a - b)) {
      if (!centres.length || c - centres[centres.length - 1]! > 1.5) {centres.push(c);}
    }
    const rankOf = (i: number) => centres.findIndex((c) => Math.abs(c - forward * along(i)) <= 1.5);
    const ranks = Array.from({ length: n }, (_, i) => rankOf(i));
    const tight = differs('laid', 'Q1', ranks, p.layer);
    if (tight) {return tight;}
    const members = (r: number) => Array.from({ length: n }, (_, i) => i).filter((i) => p.layer[i] === r);
    const gaps = e.gaps.map((_, r) => Math.round((centres[r + 1]! - centres[r]!) - Math.max(...members(r).map(thick)) / 2 - Math.max(...members(r + 1).map(thick)) / 2));
    if (gaps.some((g, r) => Math.abs(g - e.gaps[r]!) > 1)) {return violation('laid', `rank gaps ${JSON.stringify(gaps)}`, 'Q2', { actual: gaps, expected: e.gaps });}
    for (let r = 0; r < e.gaps.length + 1; r++) {
      const row = members(r).sort((a, b) => across(a) - across(b));
      for (let k = 0; k + 1 < row.length; k++) {
        const a = row[k]!, b = row[k + 1]!;
        const space = across(b) - span(b) / 2 - (across(a) + span(a) / 2);
        if (space < 40 - 1) {return violation('laid', `n${a} and n${b} only ${space}px apart`, 'Q3', { actual: space, expected: '>= 40' });}
        if (e.star && r === 1 && Math.abs(space - 40) > 1) {return violation('laid', `leaves n${a} and n${b} ${space}px apart`, 'Q4', { actual: space, expected: 40 });}
      }
    }
    if (e.path && Array.from({ length: n }, (_, i) => across(i)).some((c) => Math.abs(c - across(0)) > 1)) {
      return violation('laid', 'the chain is not straight', 'Q5', { actual: Array.from({ length: n }, (_, i) => across(i)), expected: 'one line' });
    }
    if (e.reference) {
      const drawn = drawnCrossings(p, (i) => ({ x: out.nodes[i]!.x, y: out.nodes[i]!.y, ...p.sizes[i]! }));
      if (drawn > e.reference.fewest) {return violation('laid', `${drawn} crossings, dagre manages ${e.reference.fewest}`, 'Q6', { actual: drawn, expected: `<= ${e.reference.fewest}` });}
      return differs('laid', 'Q7', out.nodes.map((nd) => ({ x: nd.x, y: nd.y })), e.reference.chosen) ?? pass;
    }
    return pass;
  },
  calibrations: [
    {
      name: 'two nodes of a rank swapped',
      law: 'Q6',
      corrupt: (t, p) => {
        const out = value(t, 'laid') as FlowData;
        const fewest = fewestCrossings(p);
        if (!isLayout(out) || fewest === null) {return undefined;}
        for (let a = 0; a < p.layer.length; a++) {
          for (let b = a + 1; b < p.layer.length; b++) {
            if (p.layer[a] !== p.layer[b]) {continue;}
            const nodes = out.nodes.map((nd, i) => (i === a ? { ...nd, x: out.nodes[b]!.x, y: out.nodes[b]!.y } : i === b ? { ...nd, x: out.nodes[a]!.x, y: out.nodes[a]!.y } : nd));
            if (drawnCrossings(p, (i) => ({ x: nodes[i]!.x, y: nodes[i]!.y, ...p.sizes[i]! })) > fewest) {return [{ checkpoint: 'laid', value: { ...out, nodes } }];}
          }
        }
        return undefined;
      },
    },
    {
      name: 'last rank pushed 10px further',
      law: 'Q2',
      corrupt: (t, p) => {
        const out = value(t, 'laid') as FlowData;
        const last = Math.max(...p.layer);
        if (!isLayout(out) || last === 0) {return undefined;}
        const sign = p.direction === 'BT' || p.direction === 'RL' ? -1 : 1;
        const nodes = out.nodes.map((nd, i) => (p.layer[i] !== last ? nd : horizontal(p.direction) ? { ...nd, x: nd.x + 10 * sign } : { ...nd, y: nd.y + 10 * sign }));
        return [{ checkpoint: 'laid', value: { ...out, nodes } }];
      },
    },
    {
      name: 'chain bent by 30px',
      law: 'Q5',
      corrupt: (t, p) => {
        const out = value(t, 'laid') as FlowData;
        if (!isLayout(out) || !shapeOf(p).path) {return undefined;}
        const nodes = out.nodes.map((nd, i) => (i !== 1 ? nd : horizontal(p.direction) ? { ...nd, y: nd.y + 30 } : { ...nd, x: nd.x + 30 }));
        return [{ checkpoint: 'laid', value: { ...out, nodes } }];
      },
    },
  ],
});

// ==== retry limit =============================================================================
//  R1: up to 300 edges, Tidy retries, so k copies of the four-edge pattern that only the reversed
//      order draws without a crossing are drawn without one. R2: past 300 edges, Tidy lays out once:
//      exactly dagre's layout with the edges as written. (Authority: RETRY_MAX_EDGES in layout.ts.)
const pattern = (k: number): FlowData => {
  const pairs = Array.from({ length: k }, (_, i) => [[`a${i}`, `c${i}`], [`b${i}`, `d${i}`], [`a${i}`, `e${i}`], [`b${i}`, `e${i}`]]).flat();
  const ids = [...new Set(pairs.flat())];
  return {
    direction: 'TD',
    nodes: ids.map((id) => ({ id, shape: 'square', label: id, x: 0, y: 0 })),
    edges: pairs.map(([source, target], i): FlowEdge => ({ id: `e${i}`, source: source!, target: target!, stroke: 'normal', arrow: 'point' })),
  };
};
const crossedCopies = (k: number, x: (id: string) => number) => Array.from({ length: k }, (_, i) => i).filter((i) =>
  (x(`a${i}`) - x(`b${i}`)) * (x(`e${i}`) - x(`d${i}`)) < 0 || (x(`a${i}`) - x(`b${i}`)) * (x(`c${i}`) - x(`d${i}`)) < 0).length;
oracleProperty({
  id: 'flow tidy retry limit',
  law: { statement: 'R1 and R2 above the property.', authority: 'RETRY_MAX_EDGES in layout.ts', limits: 'Only the boundary: 296, 300 and 304 edges.' },
  owns: ['src/webview/editors/flow/layout.ts'],
  histories: [74, 75, 76],
  label: (k) => `${k * 4} edges`,
  model: (k) => {
    if (k * 4 <= 300) {return { crossed: 0, corners: null };}
    const data = pattern(k);
    const g = new dagre.graphlib.Graph({ multigraph: true });
    g.setGraph({ rankdir: 'TB', nodesep: 40, ranksep: 64, edgesep: 20 });
    for (const n of data.nodes) {g.setNode(n.id, { width: 100, height: 40 });}
    for (const e of data.edges) {g.setEdge(e.source, e.target, {}, e.id);}
    dagre.layout(g);
    return { crossed: null, corners: data.nodes.map((n) => ({ x: Math.round(g.node(n.id).x - 50), y: Math.round(g.node(n.id).y - 20) })) };
  },
  driver: (k, observe) => {
    observe('laid', attempt(() => tidy(pattern(k), () => ({ w: 100, h: 40 }))));
  },
  check: (k, obs, e) => {
    const out = value(obs, 'laid');
    if (!isLayout(out)) {return unusable('laid', out);}
    if (e.corners) {return differs('laid', 'R2', out.nodes.map((n) => ({ x: n.x, y: n.y })), e.corners) ?? pass;}
    const x = (id: string) => out.nodes.find((n) => n.id === id)!.x;
    return differs('laid', 'R1', crossedCopies(k, x), e.crossed) ?? pass;
  },
});

// ==== edge routes =============================================================================
// Authority: the EdgeRoute comment in layout.ts and the header of edgePath.ts.
//  T1 which: right after Tidy, every edge pointing back against the direction has a route, and no
//     edge that steps to the next rank has one.
//  T2 holds: a route holds for the edge as laid out (its ends' ids and corners), and the path drawn
//     along it starts on the source's border and ends on the target's.
//  T3 clear: a route's waypoints between its ends lie outside every node, and a routed label lies
//     outside every node.
//  T4 fallback: once either end moves by more than 1px, or the edge is reversed, the route no
//     longer holds (the editor then draws the plain node-to-node path).
//  T5 drawn: the label sits where dagre left room for it (a labelled edge) or halfway along the
//     drawn path (an unlabelled one), and the arrow's heading is the unit vector of the last
//     segment, into the target; `start` is where the path begins, and `leaving` the unit vector of
//     the first segment, away from the source (crow's-foot marks sit along both). An empty graph
//     has no routes.
// "Border" in T2 is the outline drawn for the node's shape (shapes.tsx), not its bounding box.
// LIMITS: a straight segment between two waypoints can still clip a node's corner (measured: 0.6%
// of routed edges on random graphs). Self-loops and dangling edges get no route. A cylinder's caps
// are matched within 0.5px.
interface RHist { n: number; edges: [number, number, boolean][]; w: number[]; h: number[]; shapes: MermaidShape[]; direction: FlowDirection; nudge: number }
const SHAPES = Object.keys(SHAPE_LABELS) as MermaidShape[];
const ELLIPSES: ReadonlySet<MermaidShape> = new Set(['circle', 'doublecircle', 'stadium']);
type XY = { x: number; y: number };
const segDist = (p: XY, a: XY, b: XY) => {
  const ex = b.x - a.x, ey = b.y - a.y, len2 = ex * ex + ey * ey;
  const u = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * ex + (p.y - a.y) * ey) / len2)) : 0;
  return Math.hypot(p.x - a.x - u * ex, p.y - a.y - u * ey);
};
/** Reference: the polygon shapes as shapes.tsx has always drawn them (SVG `points`, 0..100 box). */
const DRAWN: Partial<Record<MermaidShape, string>> = {
  odd: '0,0 90,0 100,50 90,100 0,100',
  diamond: '50,0 100,50 50,100 0,50',
  hexagon: '20,0 80,0 100,50 80,100 20,100 0,50',
  lean_right: '18,0 100,0 82,100 0,100',
  lean_left: '0,0 82,0 100,100 18,100',
  trapezoid: '18,0 82,0 100,100 0,100',
  inv_trapezoid: '0,0 100,0 82,100 18,100',
};
/** Reference: how far p is from the outline shapes.tsx draws for `shape` over rect r, and the tolerance. */
function offOutline(p: XY, r: Rect, shape: MermaidShape | undefined): { off: number; tol: number } {
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  const at = ([x, y]: readonly [number, number]) => ({ x: r.x + (x / 100) * r.w, y: r.y + (y / 100) * r.h });
  if (shape && ELLIPSES.has(shape)) {
    // Exact on the ellipse means the normalised radius is 1.
    return { off: Math.abs(Math.hypot((p.x - cx) / (r.w / 2), (p.y - cy) / (r.h / 2)) - 1) * Math.max(r.w, r.h), tol: 1e-6 };
  }
  if (shape === 'cylinder') {
    const side = Math.min(segDist(p, at([0, 12]), at([0, 88])), segDist(p, at([100, 12]), at([100, 88])));
    const capOff = (capY: number, outward: 1 | -1) => {
      const ny = (p.y - (r.y + (capY / 100) * r.h)) / (0.12 * r.h);
      if (ny * outward > 0.01) {return Infinity;} // the inner half of the cap is not drawn as the outline
      return Math.abs(Math.hypot((p.x - cx) / (r.w / 2), ny) - 1) * 0.12 * r.h;
    };
    return { off: Math.min(side, capOff(12, 1), capOff(88, -1)), tol: 0.5 };
  }
  const poly = ((shape && DRAWN[shape]) || '0,0 100,0 100,100 0,100').split(' ').map((xy: string) => xy.split(',').map(Number) as [number, number]);
  const pts = poly.map(at);
  return { off: Math.min(...pts.map((a, i) => segDist(p, a, pts[(i + 1) % pts.length]!))), tol: 1e-6 };
}
const RMAX = 8;
const routeArb: fc.Arbitrary<RHist> = fc.record({
  n: fc.integer({ min: 0, max: RMAX }),
  edges: fc.array(fc.tuple(fc.nat(RMAX - 1), fc.nat(RMAX - 1), fc.boolean()), { minLength: 1, maxLength: 12 }),
  w: fc.array(fc.integer({ min: 40, max: 240 }), { minLength: RMAX, maxLength: RMAX }),
  h: fc.array(fc.integer({ min: 30, max: 90 }), { minLength: RMAX, maxLength: RMAX }),
  shapes: fc.array(fc.constantFrom(...SHAPES), { minLength: RMAX, maxLength: RMAX }),
  direction: fc.constantFrom(...DIRS),
  nudge: fc.integer({ min: 2, max: 40 }),
});
const rPlan = (h: RHist) => {
  const ids = Array.from({ length: h.n }, (_, i) => `n${i}`);
  const edges: FlowEdge[] = (h.n ? h.edges : [])
    .map(([a, b, l]) => [a % h.n, b % h.n, l] as const)
    .filter(([a, b]) => a !== b)
    .map(([a, b, l], i) => ({ id: `e${i}`, source: ids[a]!, target: ids[b]!, stroke: 'normal', arrow: 'point', ...(l ? { label: 'a label' } : {}) }));
  return {
    data: { direction: h.direction, nodes: ids.map((id, i) => ({ id, shape: h.shapes[i]!, label: id, x: 0, y: 0 })), edges } as FlowData,
    shapeOf: (id: string) => h.shapes[Number(id.slice(1))]!,
    size: (id: string) => ({ w: h.w[Number(id.slice(1))]!, h: h.h[Number(id.slice(1))]! }),
    nudge: h.nudge,
  };
};
/** Reference: the point at half a polyline's length (independent of edgePath.midpoint). */
function halfway(pts: { x: number; y: number }[]): { x: number; y: number } {
  if (!pts.length) {return { x: 0, y: 0 };}
  const segs = pts.slice(1).map((q, i) => ({ a: pts[i]!, b: q, len: Math.hypot(q.x - pts[i]!.x, q.y - pts[i]!.y) }));
  let want = segs.reduce((t, sg) => t + sg.len, 0) / 2;
  for (const sg of segs) {
    if (sg.len > 0 && want <= sg.len) {return { x: sg.a.x + ((sg.b.x - sg.a.x) * want) / sg.len, y: sg.a.y + ((sg.b.y - sg.a.y) * want) / sg.len };}
    want -= sg.len;
  }
  return pts[pts.length - 1]!;
}
const insideBox = (p: { x: number; y: number }, r: Rect) => p.x > r.x + 1 && p.x < r.x + r.w - 1 && p.y > r.y + 1 && p.y < r.y + r.h - 1;
oracleProperty({
  id: 'flow tidy edge routes',
  law: { statement: 'T1 to T4 above the property.', authority: 'EdgeRoute in layout.ts; edgePath.ts header', limits: 'A segment can clip a node corner; no routes for self-loops or dangling edges.' },
  owns: ['src/webview/editors/flow/layout.ts', 'src/webview/editors/flow/edgePath.ts'],
  histories: { arbitrary: routeArb, runs: 300, fixedSeeds: [1, 2] },
  resolve: rPlan,
  model: () => null,
  driver: (p, observe) => {
    const out = attempt(() => {
      const { data, routes } = tidyWithRoutes(p.data, p.size, p.data.direction);
      const rect = (id: string): Rect => { const n = data.nodes.find((x) => x.id === id)!; return { x: n.x, y: n.y, ...p.size(id) }; };
      return {
        nodes: data.nodes,
        routeCount: routes.size,
        edges: data.edges.map((e) => {
          const r = routes.get(e.id);
          const s = rect(e.source), t = rect(e.target);
          const moved = (q: Rect) => ({ ...q, x: q.x + p.nudge, y: q.y - p.nudge });
          return {
            id: e.id, source: e.source, target: e.target, route: r ?? null,
            drawn: routedPath(r, e.source, e.target, s, t, outlineOf(p.shapeOf(e.source)), outlineOf(p.shapeOf(e.target))),
            afterSourceMoved: routedPath(r, e.source, e.target, moved(s), t) !== null,
            afterTargetMoved: routedPath(r, e.source, e.target, s, moved(t)) !== null,
            // One axis at a time, so each coordinate's check is tried on its own.
            afterOneAxis: [
              routedPath(r, e.source, e.target, { ...s, x: s.x + p.nudge }, t),
              routedPath(r, e.source, e.target, { ...s, y: s.y + p.nudge }, t),
              routedPath(r, e.source, e.target, s, { ...t, x: t.x - p.nudge }),
              routedPath(r, e.source, e.target, s, { ...t, y: t.y - p.nudge }),
            ].some((x) => x !== null),
            afterReversed: routedPath(r, e.target, e.source, t, s) !== null,
            afterOtherEnd: routedPath(r, e.source, `${e.target}_`, s, t) !== null || routedPath(r, `${e.source}_`, e.target, s, t) !== null,
            afterOnePixel: routedPath(r, e.source, e.target, { ...s, x: s.x + 1, y: s.y + 1 }, { ...t, x: t.x - 1, y: t.y + 1 }) !== null,
          };
        }),
      };
    });
    observe('routes', out);
  },
  check: (p, obs) => {
    const out = value(obs, 'routes') as { nodes: FlowData['nodes']; routeCount: number; edges: { id: string; source: string; target: string; route: EdgeRoute | null; drawn: ReturnType<typeof routedPath>; afterSourceMoved: boolean; afterTargetMoved: boolean; afterOneAxis: boolean; afterReversed: boolean; afterOtherEnd: boolean; afterOnePixel: boolean }[] } | { threw: string };
    if (!out || 'threw' in out) {return violation('routes', `tidyWithRoutes threw: ${JSON.stringify(out)}`, 'T2');}
    if (!out.nodes.length && out.routeCount !== 0) {return violation('routes', 'an empty graph has routes', 'T5');}
    const rect = (id: string): Rect => { const n = out.nodes.find((x) => x.id === id)!; return { x: n.x, y: n.y, ...p.size(id) }; };
    const d = p.data.direction;
    const H = d === 'LR' || d === 'RL', fwd = d === 'BT' || d === 'RL' ? -1 : 1;
    const along = (r: Rect) => fwd * (H ? r.x + r.w / 2 : r.y + r.h / 2);
    // Ranks: the distinct node centres along the flow.
    const rows: number[] = [];
    for (const v of out.nodes.map((n) => along(rect(n.id))).sort((a, b) => a - b)) {
      if (!rows.length || v - rows[rows.length - 1]! > 1.5) {rows.push(v);}
    }
    const rank = (id: string) => rows.findIndex((r) => Math.abs(r - along(rect(id))) <= 1.5);
    for (const e of out.edges) {
      const s = rect(e.source), t = rect(e.target);
      const back = along(t) <= along(s);
      if (back && !e.route) {return violation('routes', `${e.source} -> ${e.target} points back but has no route`, 'T1');}
      if (rank(e.target) - rank(e.source) === 1 && e.route) {return violation('routes', `${e.source} -> ${e.target} steps to the next rank but has a route`, 'T1');}
      if (!e.route) {continue;}
      if (!e.drawn) {return violation('routes', `the route of ${e.source} -> ${e.target} does not hold right after Tidy`, 'T2');}
      const finite = (q: unknown) => !!q && Number.isFinite((q as { x: number }).x) && Number.isFinite((q as { y: number }).y);
      if (typeof e.drawn.d !== 'string' || !finite(e.drawn.tip) || !finite(e.drawn.label) || !finite(e.drawn.heading)) {
        return violation('routes', `the drawn path of ${e.source} -> ${e.target} is incomplete`, 'T5', { actual: e.drawn, expected: 'd, tip, label and heading' });
      }
      if (e.route.label && !finite(e.route.label)) {return violation('routes', `the label room of ${e.source} -> ${e.target} has no position`, 'T5', { actual: e.route.label, expected: 'x and y' });}
      const start = e.drawn.d.match(/^M(\S+) (\S+)/);
      if (!start) {return violation('routes', `the path of ${e.source} -> ${e.target} does not start with M`, 'T2', { actual: e.drawn.d, expected: 'M x y …' });}
      const offS = offOutline({ x: +start[1]!, y: +start[2]! }, s, p.shapeOf(e.source));
      const offT = offOutline(e.drawn.tip, t, p.shapeOf(e.target));
      if (!(offS.off <= offS.tol) || !(offT.off <= offT.tol)) {
        return violation('routes', `${e.source} -> ${e.target} does not run outline to outline`, 'T2', { actual: { start: start.slice(1), tip: e.drawn.tip, off: [offS.off, offT.off] }, expected: { source: [s, p.shapeOf(e.source)], target: [t, p.shapeOf(e.target)] } });
      }
      const others = out.nodes.filter((n) => n.id !== e.source && n.id !== e.target).map((n) => rect(n.id));
      const inner = e.route.points.slice(1, -1);
      const hit = inner.find((q) => others.some((o) => insideBox(q, o)));
      if (hit) {return violation('routes', `a waypoint of ${e.source} -> ${e.target} lies inside a node`, 'T3', { actual: hit, expected: 'outside every node' });}
      if (e.route.label && out.nodes.some((n) => insideBox(e.route!.label!, rect(n.id)))) {return violation('routes', `the label of ${e.source} -> ${e.target} lies on a node`, 'T3');}
      if (e.afterSourceMoved || e.afterTargetMoved || e.afterOneAxis || e.afterReversed || e.afterOtherEnd) {return violation('routes', `the route of ${e.source} -> ${e.target} still holds after a move or reversal`, 'T4');}
      if (!e.afterOnePixel) {return violation('routes', `the route of ${e.source} -> ${e.target} drops after a 1px move`, 'T4');}
      const labelled = !!p.data.edges.find((x) => x.id === e.id)?.label;
      if (labelled !== !!e.route.label) {return violation('routes', `${e.source} -> ${e.target}: label room ${e.route.label ? 'without' : 'missing for'} a label`, 'T5');}
      const drawnPts = [{ x: +start[1]!, y: +start[2]! }, ...inner, e.drawn.tip];
      const owedLabel = e.route.label ?? halfway(drawnPts);
      if (!(Math.hypot(e.drawn.label.x - owedLabel.x, e.drawn.label.y - owedLabel.y) <= 1e-6)) {return violation('routes', `the label of ${e.source} -> ${e.target} is misplaced`, 'T5', { actual: e.drawn.label, expected: owedLabel });}
      if (!finite(e.drawn.start) || !(Math.hypot(e.drawn.start.x - +start[1]!, e.drawn.start.y - +start[2]!) <= 1e-9) ) {return violation('routes', `the start of ${e.source} -> ${e.target} is not where its path begins`, 'T5', { actual: e.drawn.start, expected: start.slice(1) });}
      const first = inner[0]!;
      const firstLen = Math.hypot(first.x - e.drawn.start.x, first.y - e.drawn.start.y);
      const owedLeaving = { x: (first.x - e.drawn.start.x) / firstLen, y: (first.y - e.drawn.start.y) / firstLen };
      if (!finite(e.drawn.leaving) || !(Math.hypot(e.drawn.leaving.x - owedLeaving.x, e.drawn.leaving.y - owedLeaving.y) <= 1e-6)) {return violation('routes', `${e.source} -> ${e.target} leaves its source the wrong way`, 'T5', { actual: e.drawn.leaving, expected: owedLeaving });}
      const last = inner[inner.length - 1]!;
      const len = Math.hypot(e.drawn.tip.x - last.x, e.drawn.tip.y - last.y);
      const owedHeading = { x: (e.drawn.tip.x - last.x) / len, y: (e.drawn.tip.y - last.y) / len };
      if (!(Math.hypot(e.drawn.heading.x - owedHeading.x, e.drawn.heading.y - owedHeading.y) <= 1e-6)) {return violation('routes', `the arrow of ${e.source} -> ${e.target} points the wrong way`, 'T5', { actual: e.drawn.heading, expected: owedHeading });}
    }
    return pass;
  },
  calibrations: [
    {
      name: 'a back edge loses its route',
      law: 'T1',
      corrupt: (t, p) => {
        const out = value(t, 'routes') as { nodes: FlowData['nodes']; edges: { source: string; target: string; route: unknown }[] };
        if (!out?.edges) {return undefined;}
        const d = p.data.direction, H = d === 'LR' || d === 'RL', fwd = d === 'BT' || d === 'RL' ? -1 : 1;
        const along = (id: string) => { const n = out.nodes.find((x) => x.id === id)!; const z = p.size(id); return fwd * (H ? n.x + z.w / 2 : n.y + z.h / 2); };
        const i = out.edges.findIndex((e) => e.route && along(e.target) <= along(e.source));
        if (i < 0) {return undefined;}
        return [{ checkpoint: 'routes', value: { ...out, edges: out.edges.map((e, k) => (k === i ? { ...e, route: null } : e)) } }];
      },
    },
    {
      name: 'a route survives its end moving',
      law: 'T4',
      corrupt: (t) => {
        const out = value(t, 'routes') as { nodes: unknown[]; edges: { route: unknown; afterSourceMoved: boolean }[] };
        const i = out?.edges?.findIndex((e) => e.route) ?? -1;
        if (i < 0) {return undefined;}
        return [{ checkpoint: 'routes', value: { ...out, edges: out.edges.map((e, k) => (k === i ? { ...e, afterSourceMoved: true } : e)) } }];
      },
    },
  ],
});

// ==== edge path geometry ======================================================================
// Authority: the comments in edgePath.ts.
//  G1 clip: clipToOutline returns the point where the ray from the rect's centre towards p crosses
//     the outline shapes.tsx draws for the shape over that rect (on the outline, on that ray); p at
//     the centre gives the centre. (Authority: outline.ts; a cylinder's caps within 0.5px.)
//  G2 corners: roundedPath is `M` at the first point, then for each inner point either a straight
//     `L` to it (when the corner radius r = min(10, half of either segment) is under 0.5) or an `L`
//     to the point r before it, a `Q` round it to the point r after it; then `L` to the last point.
//     No points give ''.
//  G3 midpoint: the point at half the polyline's length; no points give (0, 0); a polyline of
//     zero length gives its last point.
//  G4 drawn: each polygon shape is drawn with the points it has always had (DRAWN), and an edge
//     end with no shape known is clipped to the box.
const pt = fc.record({ x: fc.integer({ min: -60, max: 60 }), y: fc.integer({ min: -60, max: 60 }) });
interface GHist { rect: { x: number; y: number; w: number; h: number }; shape: MermaidShape | undefined; p: { x: number; y: number }; atCentre: boolean; line: { x: number; y: number }[] }
const geomArb: fc.Arbitrary<GHist> = fc.record({
  rect: fc.record({ x: fc.integer({ min: -50, max: 50 }), y: fc.integer({ min: -50, max: 50 }), w: fc.integer({ min: 2, max: 80 }), h: fc.integer({ min: 2, max: 80 }) }),
  shape: fc.option(fc.constantFrom(...SHAPES), { nil: undefined, freq: 6 }),
  p: pt,
  atCentre: fc.boolean(),
  // Short polylines with repeats, so zero-length segments and tight corners occur.
  line: fc.array(fc.oneof(pt, fc.constant({ x: 0, y: 0 }), fc.constant({ x: 3, y: 0 })), { maxLength: 6 }),
});
/** Reference SVG for G2, from the law's own words. */
function owedPath(ps: { x: number; y: number }[]): string {
  if (!ps.length) {return '';}
  const out = [`M${ps[0]!.x} ${ps[0]!.y}`];
  for (let i = 1; i < ps.length; i++) {
    const v = ps[i]!, u = ps[i - 1]!, w = ps[i + 1];
    if (!w) {out.push(`L${v.x} ${v.y}`); break;}
    const inLen = Math.hypot(v.x - u.x, v.y - u.y), outLen = Math.hypot(w.x - v.x, w.y - v.y);
    const r = Math.min(10, inLen / 2, outLen / 2);
    if (r < 0.5) {out.push(`L${v.x} ${v.y}`); continue;}
    out.push(`L${v.x - ((v.x - u.x) / inLen) * r} ${v.y - ((v.y - u.y) / inLen) * r} Q${v.x} ${v.y} ${v.x + ((w.x - v.x) / outLen) * r} ${v.y + ((w.y - v.y) / outLen) * r}`);
  }
  return out.join(' ');
}
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) <= 1e-6;
oracleProperty({
  id: 'edge path geometry',
  law: { statement: 'G1 to G3 above the property.', authority: 'edgePath.ts and outline.ts comments', limits: 'Integer inputs within ±60; rects at least 2px; cylinder caps within 0.5px.' },
  owns: ['src/webview/editors/flow/outline.ts',  'src/webview/editors/flow/edgePath.ts#roundedPath', 'src/webview/editors/flow/edgePath.ts#midpoint'],
  work: { ratio: 1.0 }, // the midpoint scan stops at the halfway segment
  histories: { arbitrary: geomArb, runs: 400, fixedSeeds: [1, 2] },
  model: () => null,
  driver: (h, observe) => {
    const c = { x: h.rect.x + h.rect.w / 2, y: h.rect.y + h.rect.h / 2 };
    const p = h.atCentre ? c : h.p;
    observe('clip', attempt(() => ({ p, got: clipToOutline(h.rect, p, outlineOf(h.shape)) })));
    observe('drawn', attempt(() => (h.shape && h.shape in POLYGONS ? polygonPoints(POLYGONS[h.shape as keyof typeof POLYGONS]) : null)));
    observe('path', attempt(() => roundedPath(h.line)));
    observe('mid', attempt(() => midpoint(h.line)));
  },
  check: (h, obs) => {
    const clip = value(obs, 'clip') as { p: { x: number; y: number }; got: { x: number; y: number } };
    const r = h.rect, c = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    if (!clip?.got) {return violation('clip', `clipToOutline gave ${JSON.stringify(clip)}`, 'G1');}
    const g = clip.got, p = clip.p;
    if (p.x === c.x && p.y === c.y) {
      if (!near(g, c)) {return violation('clip', 'the centre does not clip to itself', 'G1', { actual: g, expected: c });}
    } else {
      const o = offOutline(g, r, h.shape);
      const onOutline = o.off <= o.tol;
      const crossZ = (p.x - c.x) * (g.y - c.y) - (p.y - c.y) * (g.x - c.x);
      const dot = (p.x - c.x) * (g.x - c.x) + (p.y - c.y) * (g.y - c.y);
      if (!onOutline || Math.abs(crossZ) > 1e-6 * Math.max(1, Math.hypot(p.x - c.x, p.y - c.y) * Math.hypot(g.x - c.x, g.y - c.y)) || dot <= 0) {
        return violation('clip', 'the clipped point is not where the ray crosses the outline', 'G1', { actual: g, expected: { rect: r, shape: h.shape, towards: p } });
      }
    }
    const drawn = h.shape ? DRAWN[h.shape] ?? null : null;
    return differs('drawn', 'G4', value(obs, 'drawn'), drawn) ?? differs('path', 'G2', value(obs, 'path'), owedPath(h.line)) ?? (() => {
      const m = value(obs, 'mid') as { x: number; y: number };
      const owed = halfway(h.line);
      return m && near(m, owed) ? pass : violation('mid', 'the midpoint is not halfway along', 'G3', { actual: m, expected: owed });
    })();
  },
  calibrations: [
    { name: 'clipped point pushed off the border', law: 'G1', corrupt: (t) => { const cl = value(t, 'clip') as { p: unknown; got: { x: number; y: number } }; return cl?.got ? t.map((o) => (o.checkpoint === 'clip' ? { ...o, value: { ...cl, got: { x: cl.got.x + 3, y: cl.got.y + 3 } } } : o)) : undefined; } },
    { name: 'corners left sharp', law: 'G2', corrupt: (t, h) => (owedPath(h.line).includes('Q') ? t.map((o) => (o.checkpoint === 'path' ? { ...o, value: `M${h.line.map((q) => `${q.x} ${q.y}`).join(' L')}` } : o)) : undefined) },
  ],
});

// ==== fit bounds ==============================================================================
// Authority: withRoutes in edgePath.ts (used by both editors' fit view).
//  W1 bounds: the box withRoutes returns is the smallest box holding the nodes' box and every point
//     (waypoints and label) of each route that still holds for the nodes as they are now; routes
//     that no longer hold, and edges whose node is gone, add nothing.
interface WHist { graph: RHist; moved: boolean[]; gone: number }
const fitArb: fc.Arbitrary<WHist> = fc.record({
  graph: routeArb,
  moved: fc.array(fc.boolean(), { minLength: RMAX, maxLength: RMAX }),
  gone: fc.integer({ min: -1, max: RMAX - 1 }),
});
oracleProperty({
  id: 'fit bounds with routes',
  law: { statement: 'W1 above the property.', authority: 'withRoutes in edgePath.ts', limits: 'Graphs of up to 8 nodes; a moved node shifts by the history nudge.' },
  owns: ['src/webview/editors/flow/edgePath.ts#withRoutes'],
  histories: { arbitrary: fitArb, runs: 200, fixedSeeds: [1, 2] },
  resolve: (h) => ({ ...rPlan(h.graph), moved: h.moved, gone: h.gone }),
  model: () => null,
  driver: (p, observe) => {
    observe('fit', attempt(() => {
      const { data, routes } = tidyWithRoutes(p.data, p.size, p.data.direction);
      const now = new Map(data.nodes
        .filter((_, i) => i !== p.gone)
        .map((n, i) => [n.id, { x: n.x + (p.moved[i] ? p.nudge : 0), y: n.y, ...p.size(n.id) }]));
      const rects = [...now.values()];
      const box = rects.length
        ? { x: Math.min(...rects.map((r) => r.x)), y: Math.min(...rects.map((r) => r.y)), width: Math.max(...rects.map((r) => r.x + r.w)) - Math.min(...rects.map((r) => r.x)), height: Math.max(...rects.map((r) => r.y + r.h)) - Math.min(...rects.map((r) => r.y)) }
        : { x: 0, y: 0, width: 0, height: 0 };
      const edges = data.edges.map((e) => ({ source: e.source, target: e.target, route: routes.get(e.id) }));
      return { box, edges, now: [...now], got: withRoutes(box, edges, (id) => now.get(id)) };
    }));
  },
  check: (_p, obs) => {
    const f = value(obs, 'fit') as { box: { x: number; y: number; width: number; height: number }; edges: { source: string; target: string; route?: EdgeRoute }[]; now: [string, Rect][]; got: unknown };
    if (!f?.box) {return violation('fit', `withRoutes threw: ${JSON.stringify(f)}`, 'W1');}
    const now = new Map(f.now);
    let [x0, y0, x1, y1] = [f.box.x, f.box.y, f.box.x + f.box.width, f.box.y + f.box.height];
    for (const e of f.edges) {
      const s = now.get(e.source), t = now.get(e.target), r = e.route;
      // Reference "holds": same ends, each corner within 1px of where it was laid out.
      const holds = !!r && !!s && !!t && r.source.id === e.source && r.target.id === e.target &&
        Math.abs(r.source.x - s.x) <= 1 && Math.abs(r.source.y - s.y) <= 1 && Math.abs(r.target.x - t.x) <= 1 && Math.abs(r.target.y - t.y) <= 1;
      if (!holds) {continue;}
      for (const q of [...r!.points, ...(r!.label ? [r!.label] : [])]) {
        [x0, y0, x1, y1] = [Math.min(x0, q.x), Math.min(y0, q.y), Math.max(x1, q.x), Math.max(y1, q.y)];
      }
    }
    return differs('fit', 'W1', f.got, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }) ?? pass;
  },
  calibrations: [
    {
      name: 'routes ignored',
      law: 'W1',
      corrupt: (t) => {
        const f = value(t, 'fit') as { box: unknown; got: unknown };
        if (!f?.got || JSON.stringify(f.got) === JSON.stringify(f.box)) {return undefined;}
        return t.map((o) => (o.checkpoint === 'fit' ? { ...o, value: { ...f, got: f.box } } : o));
      },
    },
  ],
});
