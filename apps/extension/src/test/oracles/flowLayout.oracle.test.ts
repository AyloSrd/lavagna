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
import type { FlowData, FlowDirection, FlowEdge } from '../../webview/format/mermaid';
import { tidy } from '../../webview/editors/flow/layout';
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
