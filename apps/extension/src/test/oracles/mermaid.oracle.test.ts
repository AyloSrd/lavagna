// Oracle: the Mermaid flowchart / ER text round trip (webview/format/mermaid.ts, er.ts). Authority: the INVARIANT and header
// comments of those files. Limits: fences < 100 KB, no sequence diagrams; a `%%` line is refused (read-only) in both.
//  1. flow round trip: tryFromMermaid(toMermaid(g), g) is g, labels tidied (newline run -> one space, trimmed, empty node label
//     -> id, empty edge label -> none); never null, never a changed graph. Fresh nodes get distinct finite layered slots.
//  2. flow text: accepted syntax (chains, `&`, pipe/inline labels, unquoted labels) parses to the plain reading and
//     re-serialises stably; unsupported statements (subgraph, classDef, :::, half-quoted labels, `%%`...) give null.
//     A graph that uses a reserved word (end, class, style...) as a node id gives null, so it is never written back.
//  3. ER round trip: parseEr(toEr(d)) is d in canonical form (cleaned labels, key order, related entities first), toEr is stable
//     on the second pass, indentation is ignored, `%%`/unsupported lines/bad blocks give null. 4. dispatch follows the first
//     non-blank, non-`%%` line. 5. caps: at the cap (100 KB, 2000 nodes, 4000 edges, 2000 attributes) editable, one past null.
import fc from 'fast-check';
import { differs, pass, oracleProperty, type Observation } from '@tanstack/oracles';
import { expect, test } from 'vitest';
import { EDGE_STYLES, toMermaid, tryFromMermaid, type FlowData, type MermaidShape } from '../../webview/format/mermaid';
import { isErDiagram, mermaidEditorFor, parseEr, patchAttribute, toEr, toIdent, type ErAttribute, type ErData } from '../../webview/format/er';
type Val<A> = A extends fc.Arbitrary<infer T> ? T : never;
const plain = (v: unknown) => JSON.parse(JSON.stringify(v ?? null));
const run = (f: () => unknown) => { try { const v = f(); return v === undefined ? 'undefined' : plain(v); } catch (e) { return `threw ${e}`; } }; // a throw is an observation
const at = (o: ReadonlyArray<Observation>, cp: string) => o.find((x) => x.checkpoint === cp)?.value;
const ins = (l: string[], i: number, x: string) => [...l.slice(0, i), x, ...l.slice(i)];
const pick = <T>(xs: readonly T[]) => fc.constantFrom(...xs);
const piece = pick(['', ' ', '"', '|', '[', ']', '(', ')', '{', '}', '>', '/', '\\', '#', '%%', ':::', '&', '-->', 'end', 'x', 'é', '😀', '\n', '\t', ' ', '&amp;', '&quot;', 'R&D']);
const text = (p: fc.Arbitrary<string>) => fc.array(p, { maxLength: 5 }).map((a) => a.join('')), awkward = text(piece);
const tidy = (l: string) => l.replace(/\s*\n\s*/g, ' ').trim(); // flow: newline runs collapse, ends trimmed
const BR: Record<MermaidShape, [string, string]> = {
  square: ['[', ']'], round: ['(', ')'], stadium: ['([', '])'], subroutine: ['[[', ']]'], cylinder: ['[(', ')]'],
  circle: ['((', '))'], doublecircle: ['(((', ')))'], odd: ['>', ']'], diamond: ['{', '}'], hexagon: ['{{', '}}'],
  lean_right: ['[/', '/]'], lean_left: ['[\\', '\\]'], trapezoid: ['[/', '\\]'], inv_trapezoid: ['[\\', '/]'],
};
const shape = pick(Object.keys(BR) as MermaidShape[]);
const stroke = pick(['normal', 'dotted', 'thick'] as const), arrow = pick(['point', 'open'] as const);
const RESERVED = ['subgraph', 'end', 'classDef', 'class', 'style', 'linkStyle', 'click', 'direction', 'accTitle', 'accDescr'];
const id = fc.oneof(pick(['a', 'b', 'n1', '_', '0', 'graph', 'flowchart', 'o', 'x', 'endx', 'class2']), fc.stringMatching(/^[A-Za-z0-9_]{1,5}$/)).filter((s) => !RESERVED.includes(s));
const graph = (ids: fc.Arbitrary<string>, label: fc.Arbitrary<string>): fc.Arbitrary<FlowData> =>
  fc.uniqueArray(ids, { minLength: 1, maxLength: 5 }).chain((names) => {
    const n = pick(names);
    const edge = fc.record({ source: n, target: n, label: fc.option(label, { nil: undefined }), stroke, arrow });
    return fc.record({
      direction: pick(['TD', 'TB', 'LR', 'RL', 'BT'] as const),
      nodes: fc.tuple(...names.map((nm) => fc.record({ id: fc.constant(nm), shape, label, x: fc.integer(), y: fc.integer() }))),
      edges: fc.array(edge, { maxLength: 6 }).map((es) => es.map((e, i) => ({ id: `e${i + 1}`, ...e }))),
    });
  });
const flowExpected = (g: FlowData) => plain({ ...g, nodes: g.nodes.map((n) => ({ ...n, label: tidy(n.label) || n.id })), edges: g.edges.map((e) => ({ ...e, label: tidy(e.label ?? '') || undefined })) });
const flowTrip = (g: FlowData, prev: FlowData = g) => run(() => tryFromMermaid(toMermaid(g), prev));
const layoutOk = (g: FlowData, f: FlowData) => { // distinct finite slots; if every edge is forward, each goes to a deeper level
  const ix = (n: string) => g.nodes.findIndex((m) => m.id === n), k = g.direction === 'LR' || g.direction === 'RL' ? 'x' : 'y', p = f.nodes.map((n) => `${n.x},${n.y}`);
  return new Set(p).size === p.length && f.nodes.every((n) => n.x >= 0 && n.y >= 0 && Number.isFinite(n.x + n.y)) && (!g.edges.every((e) => ix(e.source) < ix(e.target)) || g.edges.every((e) => f.nodes[ix(e.target)][k] > f.nodes[ix(e.source)][k]));
};
const noXY = (g: FlowData | null) => (g && typeof g === 'object' ? plain({ ...g, nodes: g.nodes.map(({ x, y, ...n }) => n) }) : g);
oracleProperty({
  id: 'flow round trip',
  law: { statement: 'tryFromMermaid(toMermaid(g), g) is g (labels tidied), and the same without prev apart from x/y', authority: 'INVARIANT in mermaid.ts', limits: 'ids outside the reserved words (a regression test below covers those)' },
  owns: ['src/webview/format/mermaid.ts'],
  histories: { arbitrary: graph(id, awkward), runs: 300, fixedSeeds: [1, 2] },
  model: (g) => flowExpected(g),
  driver: (g, observe) => { observe('prev', flowTrip(g)); observe('fresh', flowTrip(g, { direction: 'TD', nodes: [], edges: [] })); observe('empty', run(() => tryFromMermaid(' \n\t')));
    observe('headless', ['a --> b', '%% only', 'flowchart', 'graph XX'].map((t) => run(() => tryFromMermaid(t))));
    observe('styles', EDGE_STYLES.map((t) => run(() => { const e = tryFromMermaid(`flowchart TD\n a ${t.op} b`)!.edges[0]; return e.stroke === t.stroke && e.arrow === t.arrow && toMermaid({ direction: 'TD', nodes: [], edges: [{ id: 'e1', source: 'a', target: 'b', stroke: t.stroke, arrow: t.arrow }] }).includes(` ${t.op} `); })));
  },
  check: (g, o, want) => differs('prev', 'round trip', at(o, 'prev'), want) ?? differs('fresh', 'round trip without positions', noXY(at(o, 'fresh') as FlowData), noXY(want)) ?? differs('layout', 'fresh nodes get distinct finite slots', typeof at(o, 'fresh') === 'object' && layoutOk(g, at(o, 'fresh') as FlowData), true) ?? differs('empty', 'blank text is the empty flow', at(o, 'empty'), { direction: 'TD', nodes: [], edges: [] }) ?? differs('headless', 'no flowchart header is read-only', at(o, 'headless'), Array(4).fill(null)) ?? differs('styles', 'EDGE_STYLES agrees with parser and writer', at(o, 'styles'), Array(6).fill(true)) ?? pass,
  calibrations: [{ name: 'a lost edge label', law: 'round trip', corrupt: (t) => t.map((x) => (x.checkpoint === 'prev' ? { ...x, value: { ...(x.value as object), edges: [] } } : x)) }],
});
// Law 2. A statement is a chain of `&` groups joined by edges; each ref may carry a shape+label declaration.
const oneLine = awkward.map((s) => s.replace(/\n/g, ' ')); // a raw newline would split the statement
const lbl = fc.oneof(oneLine.map((t) => ({ t, q: true })), pick(['', 'a', 'b c', ' d ']).map((t) => ({ t, q: false })));
const ref = fc.record({ id, decl: fc.option(fc.record({ shape, l: lbl }), { nil: undefined }) });
const hop = fc.record({ stroke, arrow, how: pick(['plain', 'pipe', 'quoted', 'inline']), l: pick(['a', 'b c']), q: oneLine });
const stmt = fc.record({ groups: fc.array(fc.array(ref, { minLength: 1, maxLength: 2 }), { minLength: 1, maxLength: 3 }), hops: fc.array(hop, { minLength: 2, maxLength: 2 }), noise: pick(['', '  ']) });
const BAD = ['%% hi', '%% a --> b', 'a --> end', 'class --> b', 'subgraph s', 'end', 'classDef x fill:#f00', 'class a b', 'style a fill:#f00', 'linkStyle 0 stroke:red', 'click a href "x"', 'direction LR', 'accTitle: t', 'a:::cls', 'a --o b', 'a --x b', 'a <--> b', 'a -->|"x b', 'a["x', 'a["x"b', 'a(x(y))', 'a b', 'a -- x b', 'a --> ', 'a --> b;'];
const PLAIN = { normal: ['-->', '---'], dotted: ['-.->', '-.-'], thick: ['==>', '==='] } as const;
const q = (t: string) => t.replace(/&(?=(?:quot|amp);)/g, '&amp;').replace(/"/g, '&quot;'); // what a writer escapes inside quotes
const renderHop = (h: Val<typeof hop>) => {
  const op = PLAIN[h.stroke][h.arrow === 'point' ? 0 : 1], label = h.how === 'pipe' ? `|${h.l}|` : h.how === 'quoted' ? `|"${q(h.q)}"|` : '';
  return h.how === 'inline' ? `${{ normal: '--', dotted: '-.', thick: '==' }[h.stroke]} ${h.l} ${h.stroke === 'dotted' ? op.slice(1) : op}` : op + label;
};
const renderRef = (r: Val<typeof ref>) => r.id + (r.decl ? BR[r.decl.shape][0] + (r.decl.l.q ? `"${q(r.decl.l.t)}"` : r.decl.l.t) + BR[r.decl.shape][1] : '');
oracleProperty({
  id: 'flow text dialect',
  law: { statement: 'accepted flowchart text parses to the plain reading (first-appearance node order, last declaration wins, & multiplies), and re-serialising re-parses identically', authority: 'mermaid.ts header comment', limits: 'only these syntaxes; unsupported statements are not generated' },
  owns: ['src/webview/format/mermaid.ts'],
  histories: { arbitrary: fc.record({ dir: pick(['TD', 'LR', 'BT']), stmts: fc.array(stmt, { minLength: 1, maxLength: 4 }), bad: pick(BAD), at: fc.nat(8) }), runs: 300, fixedSeeds: [1, 2] },
  model: ({ dir, stmts }) => {
    const nodes = new Map<string, { id: string; shape: string; label: string }>(), edges: object[] = [];
    for (const { groups, hops } of stmts) {
      groups.flat().forEach((r) => nodes.set(r.id, { ...(nodes.get(r.id) ?? { id: r.id, shape: 'square', label: '' }), ...(r.decl ? { shape: r.decl.shape, label: tidy(r.decl.l.t) } : {}) }));
      groups.slice(1).forEach((g, i) => groups[i].forEach((a) => g.forEach((b) => { const h = hops[i], l = h.how === 'quoted' ? h.q : h.how === 'plain' ? '' : h.l;
        edges.push({ id: `e${edges.length + 1}`, source: a.id, target: b.id, label: tidy(l) || undefined, stroke: h.stroke, arrow: h.arrow }); })));
    }
    return plain({ direction: dir, nodes: [...nodes.values()].map((n) => ({ ...n, label: n.label || n.id })), edges });
  },
  driver: ({ dir, stmts, bad, at: pos }, observe) => {
    const lines = [`flowchart ${dir}`, ...stmts.flatMap((s) => [s.noise, '  ' + s.groups.map((g, i) => g.map(renderRef).join(' & ') + (i < s.groups.length - 1 ? ` ${renderHop(s.hops[i])} ` : '')).join('')])], text = lines.join('\n');
    lines.splice(1 + (pos % lines.length), 0, bad);
    observe('bad', run(() => tryFromMermaid(lines.join('\n'))));
    const first = run(() => tryFromMermaid(text));
    observe('parsed', noXY(first));
    if (first) { observe('stable', run(() => tryFromMermaid(toMermaid(first), first))); observe('first', first); }
  },
  check: (_p, o, want) => differs('parsed', 'plain reading', at(o, 'parsed'), want) ?? differs('stable', 'reserialise is stable', at(o, 'stable'), at(o, 'first')) ?? differs('bad', 'unsupported statements are read-only', at(o, 'bad'), null) ?? pass,
});
// Law 3. ER. Names follow NAME/WORD; reserved names are covered by the regressions below.
const ER_RESERVED = ['direction', 'classDef', 'class', 'style', 'title', 'accTitle', 'accDescr'];
const ename = fc.oneof(pick(['erDiagram', 'end', 'PK', 'subgraph', 'a-b', '_']), fc.stringMatching(/^[A-Za-z_][A-Za-z0-9_-]{0,5}$/)).filter((s) => !ER_RESERVED.includes(s));
const word = fc.oneof(pick(['PK', 'int', 'varchar(255)', 'a[]']), fc.stringMatching(/^[A-Za-z_][A-Za-z0-9_\-[\]()]{0,5}$/));
const KEYS = ['PK', 'FK', 'UK'] as const, CARD = ['zeroOrOne', 'exactlyOne', 'zeroOrMore', 'oneOrMore'] as const;
const attr = fc.record({ type: word, name: word, keys: fc.shuffledSubarray([...KEYS, 'PK'] as const), comment: fc.option(awkward, { nil: undefined }) });
const erData = (names: fc.Arbitrary<string>): fc.Arbitrary<ErData> => fc.uniqueArray(names, { minLength: 1, maxLength: 4 }).chain((ns) => fc.record({
  entities: fc.shuffledSubarray(ns, { minLength: ns.length }).chain((order) => fc.tuple(...order.map((name) => fc.record({ name: fc.constant(name), attributes: fc.array(attr, { maxLength: 3 }) })))),
  relationships: fc.array(fc.record({ from: pick(ns), to: pick(ns), left: pick(CARD), right: pick(CARD), identifying: fc.boolean(), label: awkward }), { maxLength: 4 }),
}));
const UNSUP = ['direction LR', 'classDef x fill:#f9f', 'style A fill:#f9f', 'title T', 'title', 'class', 'class A foo', 'accTitle: t', 'A["Alias"]', 'A one or more to many B : x', 'A ||--o{ B', 'what is this'];
const TAIL = ['Zz {\n  ???\n}', 'Zz {\n  int id'];
const clean = (s: string) => s.replace(/"/g, "'").split(/\s+/).filter(Boolean).join(' ');
const erExpected = (d: ErData) => {
  const first = [...new Set(d.relationships.flatMap((r) => [r.from, r.to]))], by = new Map(d.entities.map((e) => [e.name, e]));
  const entities = [...first, ...d.entities.map((e) => e.name).filter((n) => !first.includes(n))].map((n) => ({ name: n, attributes: by.get(n)!.attributes.map((a) => ({ ...a, keys: KEYS.filter((k) => a.keys.includes(k)), comment: a.comment === undefined ? undefined : clean(a.comment) })) }));
  return plain({ entities, relationships: d.relationships.map((r) => ({ ...r, label: clean(r.label) })) });
};
oracleProperty({
  id: 'er round trip',
  law: { statement: 'parseEr(toEr(d)) is d in canonical form; toEr is a fixed point after one pass; layout noise is ignored; a %% line gives null', authority: 'er.ts header comment', limits: 'WORD/NAME grammar; reserved entity names are covered below' },
  owns: ['src/webview/format/er.ts'],
  histories: { arbitrary: fc.record({ d: erData(ename), pad: fc.nat(3), comment: fc.nat(20), bad: pick(UNSUP), tail: pick(TAIL) }), runs: 300, fixedSeeds: [1, 2] },
  model: ({ d }) => erExpected(d),
  driver: ({ d, pad, comment, bad, tail }, observe) => {
    const text = toEr(d), lines = text.split('\n'), parsed = run(() => parseEr(text)), parse = (l: string[]) => run(() => parseEr(l.join('\n')));
    observe('parsed', parsed);
    observe('padded', parse(lines.flatMap((l) => [' '.repeat(pad) + l, ''])));
    observe('commented', parse(ins(lines, comment % (lines.length + 1), '%% note')));
    observe('bad', parse(ins(lines, 1, bad)));
    observe('tail', parse([...lines, tail]));
    observe('extra', parse([...lines, 'Zz__q  {  }']));
    observe('header', run(() => [parseEr(' \n'), parseEr('flowchart TD'), parseEr('erDiagramX')]));
    observe('stable', run(() => [toEr(parsed) === toEr(parseEr(toEr(parsed))!)]));
  },
  check: (_p, o, want) => differs('parsed', 'round trip', at(o, 'parsed'), want) ?? differs('padded', 'layout noise', at(o, 'padded'), want) ?? differs('commented', 'comment is read-only', at(o, 'commented'), null) ?? differs('stable', 'fixed point', at(o, 'stable'), [true]) ?? differs('header', 'blank is empty; another header is read-only', at(o, 'header'), [{ entities: [], relationships: [] }, null, null]) ?? differs('bad', 'unsupported line', at(o, 'bad'), null) ?? differs('tail', 'bad or open block', at(o, 'tail'), null) ?? differs('extra', 'empty block', at(o, 'extra'), { ...want, entities: [...want.entities, { name: 'Zz__q', attributes: [] }] }) ?? pass,
});
// Law 3b. Editing an attribute's comment in the visual editor (patchAttribute).
//  E1 a patched comment becomes clean(text), the same cleaning the fence applies; one that cleans
//     to nothing is removed. Type, name and the other fields are kept; keys are replaced if given.
//  E2 a patch without a comment keeps the comment as it was, or none.
//  E3 the edited comment reads back the same from the fence (toEr, then parseEr).
//  E4 a type or name patch goes through toIdent(text, old, 'word'), as the editor's fields always did.
const blankish = pick(['', '   ', '\t', '"', '""', ' " ']);
oracleProperty({
  id: 'er attribute edit',
  law: { statement: 'E1-E4 above the property', authority: 'patchAttribute in er.ts', limits: 'toIdent itself is covered by the ER tests' },
  owns: ['src/webview/format/er.ts#patchAttribute'],
  histories: {
    arbitrary: fc.record({
      a: attr,
      comment: fc.option(fc.oneof(awkward, blankish), { nil: undefined }),
      keys: fc.option(fc.shuffledSubarray([...KEYS]), { nil: undefined }),
      type: fc.option(fc.oneof(word, awkward), { nil: undefined }),
      name: fc.option(fc.oneof(word, awkward), { nil: undefined }),
    }),
    runs: 300,
    fixedSeeds: [1, 2],
  },
  model: ({ a, comment, keys, type, name }) => {
    const want: Record<string, unknown> = {
      type: type === undefined ? a.type : toIdent(type, a.type, 'word'),
      name: name === undefined ? a.name : toIdent(name, a.name, 'word'),
      keys: keys ?? a.keys,
    };
    const c = comment === undefined ? a.comment : clean(comment);
    if (comment === undefined ? c !== undefined : c) {want.comment = c;}
    return plain(want);
  },
  driver: ({ a, comment, keys, type, name }, observe) => {
    const patch: Partial<ErAttribute> = {
      ...(comment !== undefined ? { comment } : {}),
      ...(keys ? { keys: [...keys] } : {}),
      ...(type !== undefined ? { type } : {}),
      ...(name !== undefined ? { name } : {}),
    };
    const edited = run(() => patchAttribute(a, patch));
    observe('edited', edited);
    observe('hasCommentKey', run(() => 'comment' in patchAttribute(a, patch)));
    if (comment !== undefined) {
      observe('fence', run(() => parseEr(toEr({ entities: [{ name: 'E', attributes: [patchAttribute(a, patch)] }], relationships: [] }))!.entities[0]!.attributes[0]!.comment ?? null));
    }
  },
  check: ({ a, comment }, o, want) => {
    const w = want as { comment?: string };
    return differs('edited', comment === undefined ? 'E2/E4' : 'E1/E4', at(o, 'edited'), want) ??
      differs('hasCommentKey', comment === undefined ? 'E2' : 'E1', at(o, 'hasCommentKey'), comment === undefined ? a.comment !== undefined || 'comment' in a : w.comment !== undefined) ??
      (comment !== undefined ? differs('fence', 'E3', at(o, 'fence'), w.comment ?? null) : undefined) ??
      pass;
  },
});
// Law 4.
const dline = pick(['', '  ', '%% c', '%%{init: {}}%%', 'erDiagram', ' erDiagram x', 'erDiagramX', 'sequenceDiagram', 'SEQUENCEDIAGRAM', 'sequenceDiagramX', 'flowchart TD', 'graph LR', 'foo', 'ErDiagram']);
oracleProperty({
  id: 'editor dispatch',
  law: { statement: 'mermaidEditorFor picks er / sequence / flow from the first non-blank, non-%% line (word-boundary keywords, sequence case-insensitive, empty is flow)', authority: 'er.ts and sequence.ts doc comments', limits: 'keywords listed in the generator' },
  owns: ['src/webview/format/er.ts#mermaidEditorFor'],
  histories: { arbitrary: fc.record({ lines: fc.array(dline, { maxLength: 4 }), eol: pick(['\n', '\r\n']) }), runs: 200, fixedSeeds: [1, 2] },
  model: ({ lines }) => {
    const first = lines.map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('%%')) ?? 'flowchart';
    const word = (k: string, i: boolean) => (i ? first.toLowerCase().startsWith(k.toLowerCase()) : first.startsWith(k)) && !/^\w/.test(first.slice(k.length));
    return word('erDiagram', false) ? 'er' : word('sequenceDiagram', true) ? 'sequence' : 'flow';
  },
  driver: ({ lines, eol }, observe) => { observe('editor', run(() => mermaidEditorFor(lines.join(eol)))); observe('is', run(() => isErDiagram(lines.join(eol)))); },
  check: (_p, o, want) => differs('editor', 'dispatch', at(o, 'editor'), want) ?? differs('is', 'isErDiagram', at(o, 'is'), want === 'er') ?? pass,
});
// Law 5: caps, at and one past each.
const rep = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join('\n');
const LIMIT = { nodes: 2000, nodeEdge: 2000, edges: 4000, bytes: 100000, attrs: 2000, erBytes: 100000, items: 2000 };
oracleProperty({
  id: 'size caps',
  law: { statement: 'a fence within the cap parses; one past it is read-only (null)', authority: 'MAX_* constants in mermaid.ts and er.ts', limits: 'the ER item count is checked at MAX_ITEMS and MAX_ITEMS + 1' },
  owns: ['src/webview/format/mermaid.ts#tryFromMermaid', 'src/webview/format/er.ts#parseEr'],
  histories: (Object.entries(LIMIT).flatMap(([k, n]) => [n, n + 1].map((m) => ({ k: k as keyof typeof LIMIT, n: m })))),
  model: ({ k, n }) => n <= LIMIT[k],
  driver: ({ k, n }, observe) => {
    const nodes = `flowchart TD\n${rep(n, (i) => `n${i}`)}`, er = { attrs: `erDiagram\nA {\n${rep(n, (i) => `int a${i}`)}\n}`, erBytes: 'erDiagram' + ' '.repeat(n - 9), items: `erDiagram\n${rep(n, (i) => `E${i}`)}` };
    const flow = { nodes, nodeEdge: nodes + '\nn0 --> n1', edges: `flowchart TD\n${rep(n, () => 'a --> b')}`, bytes: 'flowchart TD' + ' '.repeat(n - 12) };
    observe('parsed', run(() => (k in er ? parseEr(er[k as keyof typeof er]) : tryFromMermaid(flow[k as keyof typeof flow]))) !== null);
  },
  check: (_p, o, want) => differs('parsed', 'cap', at(o, 'parsed'), want) ?? pass,
});
// Regressions for the bugs this oracle found (all fixed).
const trip = (g: FlowData) => { expect(flowTrip(g)).toEqual(flowExpected(g)); };
test('reserved node ids (end, class, style...) are refused, never written back unreadable', () => {
  fc.assert(fc.property(graph(pick(RESERVED), awkward), (g) => { expect(flowTrip(g)).toBeNull(); }));
  expect(tryFromMermaid('flowchart TD\n  a --> end')).toBeNull();
});
test('a literal "&quot;" in a label round-trips, and R&D is written unchanged', () => {
  fc.assert(fc.property(graph(id, text(fc.oneof(piece, pick(['&quot;', '&amp;quot;'])))), trip));
  expect(toMermaid({ direction: 'TD', nodes: [{ id: 'a', shape: 'square', label: 'R&D', x: 0, y: 0 }], edges: [] })).toContain('a["R&D"]');
});
test('a %% comment makes a flowchart read-only instead of being dropped on save', () => {
  expect(tryFromMermaid('flowchart TD\n  %% keep me\n  a --> b')).toBeNull();
});
test('ER: 2000 entities are editable, 2001 are read-only', () => {
  expect(parseEr(`erDiagram\n${rep(2000, (i) => `E${i}`)}`)).not.toBeNull();
  expect(parseEr(`erDiagram\n${rep(2001, (i) => `E${i}`)}`)).toBeNull();
});
test('ER: reserved entity names (class, style, title...) are refused, never written back unreadable', () => {
  fc.assert(fc.property(erData(pick(ER_RESERVED)), (d) => { expect(parseEr(toEr(d))).toBeNull(); }));
  expect(parseEr('erDiagram\n  A ||--o{ class : has')).toBeNull();
});
