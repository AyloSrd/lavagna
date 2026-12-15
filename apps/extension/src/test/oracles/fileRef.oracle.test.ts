// Oracle for the File Reference picker: ranking (fuzzy.ts) and link format (fileRef.ts).
//
// LAWS (authority: the doc comments in fuzzy.ts / fileRef.ts and the scoring rules in the task brief).
//  R1 fuzzyFilter(paths, q, n): q is trimmed and lower-cased. Empty q -> the first n paths unchanged.
//     Otherwise keep paths whose lower-cased text contains q as a subsequence, score each by greedy
//     leftmost matching (+1 per hit, +3 more if the hit follows the previous hit, +6 more if it sits
//     at index 0 or after one of / . - _ ; minus 0.01 per character), sort by score desc, then path
//     length asc, then localeCompare, and take n. Duplicates stay as separate entries.
//  R2 partitionPicks: pinned = the picks in insertion order, even if they match nothing or are not
//     in paths; rest = R1 over the paths that are not picked (picks excluded BEFORE the cap).
//  F1 formatFileRef: the visible path is the input with \ -> / and control chars, [ ] ` -> _.
//     The target is that path with % < > percent-encoded, + #L<s>, #L<s>-L<e> or #L1, wrapped in
//     <...> iff it has space ( ).
//  F2 round trip: parseFileRefTarget(target) returns exactly the displayed path (so the link opens
//     the file the text names) and the ref's lines ({1,1} for a whole-file ref).
// LIMITS: scoring is greedy, not best-alignment. Paths are < 100 chars, so the 0.01 length term is a
// pure tie-break. Negative or fractional limits are out of contract. Lines are 1 <= start <= end.
import fc from 'fast-check';
import { it } from 'vitest';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { fuzzyFilter, partitionPicks } from '../../domain/references/fuzzy';
import { formatFileRef, parseFileRefTarget } from '../../domain/references/fileRef';

const ALPHA = ['a', 'b', 'c', 'A', 'B', '/', '.', '-', '_', ' ', 'é', 'É', 'İ', 'ß', '😀'];
const text = (max: number) =>
  fc.array(fc.constantFrom(...ALPHA), { maxLength: max }).map((c) => c.join(''), (s) => [...(s as string)]);

// ---- ranking model: filter, score, full sort, slice --------------------------------------------
function centiScore(q: string, path: string): number | null {
  const hay = path.toLowerCase().split('');
  const hits: number[] = [];
  for (const ch of q.split('')) {
    const at = hay.indexOf(ch, hits.length ? hits[hits.length - 1]! + 1 : 0);
    if (at < 0) {return null;}
    hits.push(at);
  }
  const pts = hits.reduce((sum, at, k) => sum + 1 + (hits[k - 1] === at - 1 ? 3 : 0) + ('/.-_'.includes(at === 0 ? '/' : hay[at - 1]!) ? 6 : 0), 0);
  return pts * 100 - hay.length;
}
function rank(paths: string[], query: string, limit: number): string[] {
  const q = query.trim().toLowerCase();
  if (q === '') {return paths.slice(0, limit);}
  return paths
    .map((p) => ({ p, s: centiScore(q, p) }))
    .filter((x): x is { p: string; s: number } => x.s !== null)
    .sort((a, b) => b.s - a.s || a.p.length - b.p.length || a.p.localeCompare(b.p))
    .map((x) => x.p)
    .slice(0, limit);
}

// A history is plain data (so it can shrink); `resolve` turns it into the concrete query and picks.
interface Rank { paths: string[]; query: string; limit: number; picks: number[]; derive: number | null; mask: boolean[]; extra: string }
interface Plan { paths: string[]; query: string; limit: number; picks: string[] }
const rankArb: fc.Arbitrary<Rank> = fc.record({
  paths: fc.array(text(12), { maxLength: 9 }),
  query: text(4),
  limit: fc.oneof(fc.constant(0), fc.nat(12), fc.nat(60)),
  picks: fc.array(fc.nat(8), { maxLength: 3 }),
  derive: fc.option(fc.nat(8), { nil: null }), // when set, the query is a subsequence of that path
  mask: fc.array(fc.boolean(), { maxLength: 12 }),
  extra: text(3), // a pick that is not in `paths`, sometimes
});
const resolve = (h: Rank): Plan => {
  const src = h.derive === null ? undefined : h.paths[h.derive % Math.max(h.paths.length, 1)];
  const query = src === undefined ? h.query : [...src].filter((_, k) => h.mask[k]).join('');
  const picks = h.picks.flatMap((i) => (h.paths.length ? [h.paths[i % h.paths.length]!] : []));
  return { paths: h.paths, query, limit: h.limit, picks: [...new Set(h.extra.length === 1 ? [...picks, h.extra] : picks)] };
};
const base = { derive: null, mask: [], extra: '', picks: [] as number[] };
// A production throw is an observation, so a law (not a crash) judges it.
const attempt = <T>(f: () => T): T | { threw: string } => {
  try { return f(); } catch (e) { return { threw: String(e) }; }
};
const rankStates = ['limit0', 'ties', 'pickInTop', 'limitAbove', 'emptyQuery'];
const built = (name: string, enters: string, f: Partial<Rank>) => ({ name, enters: [enters], build: (g: Rank): Rank => ({ ...g, ...base, ...f }) });

oracleProperty({
  id: 'file reference ranking and picks',
  law: { statement: 'R1 and R2 in the file header.', authority: 'fuzzy.ts doc comments', limits: 'Greedy scoring; paths under 100 chars; limit >= 0.' },
  owns: ['src/domain/references/fuzzy.ts'],
  work: { ratio: 1.02 }, // a loop that scans one extra position changes no observation, only cost
  histories: {
    arbitrary: rankArb,
    states: rankStates,
    runs: 300,
    fixedSeeds: [1, 2],
    constructed: [
      built('limit zero', 'limit0', { paths: ['ab'], query: 'a', limit: 0 }),
      built('equal score and length', 'ties', { paths: ['Ab', 'aB', 'ab', 'AB'], query: 'ab', limit: 5 }),
      built('pick is the best match', 'pickInTop', { paths: ['c/ab', 'ab', 'a.b', 'a_b'], query: 'ab', limit: 2, picks: [2] }),
      built('limit above matches', 'limitAbove', { paths: ['ab', 'ba', 'a-b'], query: 'ab', limit: 50 }),
      built('blank query', 'emptyQuery', { paths: ['b', 'a', 'b'], query: '  ', limit: 2 }),
    ],
  },
  resolve,
  reached: (p) => {
    const blank = p.query.trim() === '';
    const top = rank(p.paths, p.query, p.limit);
    return [
      ...(p.limit === 0 ? ['limit0'] : []),
      ...(blank ? ['emptyQuery'] : []),
      ...(!blank && rank(p.paths, p.query, 999).length < p.limit ? ['limitAbove'] : []),
      ...(!blank && p.picks.some((k) => top.includes(k)) ? ['pickInTop'] : []),
      ...(new Set(top.map((t) => t.toLowerCase())).size < top.length ? ['ties'] : []),
    ];
  },
  model: (p) => ({
    plain: rank(p.paths, p.query, p.limit),
    pinned: p.picks,
    rest: rank(p.paths.filter((x) => !p.picks.includes(x)), p.query, p.limit),
  }),
  driver: (p, observe) => {
    observe('filter', attempt(() => fuzzyFilter(p.paths, p.query, p.limit)));
    observe('partition', attempt(() => partitionPicks(p.paths, p.query, new Set(p.picks), p.limit)));
  },
  check: (_p, obs, e) =>
    differs('filter', 'R1', obs[0]!.value, e.plain) ??
    differs('partition', 'R2', obs[1]!.value, { pinned: e.pinned, rest: e.rest }) ??
    pass,
  calibrations: [
    { name: 'drops the last ranked row', law: 'R1', corrupt: (t) => (Array.isArray(t[0]?.value) && t[0].value.length ? [{ checkpoint: 'filter', value: t[0].value.slice(1) }, ...t.slice(1)] : undefined) },
    { name: 'picks not pinned', law: 'R2', corrupt: (t, p) => (p.picks.length ? [t[0]!, { checkpoint: 'partition', value: { pinned: [], rest: (t[1]!.value as { rest: string[] }).rest } }] : undefined) },
  ],
});

// ---- reference format model -------------------------------------------------------------------
// History: a path and lines to format (F1, F2), and a raw link target to parse (F3).
const chars = (cs: string[], max: number) => fc.array(fc.constantFrom(...cs), { maxLength: max }).map((c) => c.join(''), (s) => [...(s as string)]);
type Lines = { start: number; end: number };
interface Ref { path: string; lines?: Lines; tpath: string; wrap: boolean; frag: string }
// `tpath` never holds a newline, which `.` rejects.
const refArb: fc.Arbitrary<Ref> = fc.record({
  path: chars(['a', 'b', '/', '\\', ' ', '(', ')', '[', ']', '`', '\n', '\x07', '#', 'L', '1', '-', '.', 'é', '<', '>', '%', '3', 'C'], 10),
  lines: fc.option(
    fc.record({ start: fc.integer({ min: 1, max: 5000 }), span: fc.nat(50) }).map(
      (r) => ({ start: r.start, end: r.start + r.span }),
      (l) => ({ start: (l as Lines).start, span: (l as Lines).end - (l as Lines).start }),
    ),
    { nil: undefined },
  ),
  tpath: chars(['a', ' ', '#', 'L', '1', '-', '<', '>', '.'], 8),
  wrap: fc.boolean(),
  frag: fc.constantFrom('', '#L', '#L7', '#L7-L9', '#L9-L7', '#L0', '#L3-L0', '#L1-L', '#L' + '9'.repeat(30), '#L9007199254740993', '#L9007199254740991', '#L2-L9007199254740991', '#L2-L' + '9'.repeat(30)),
});
const MAX = 9007199254740991n;
// F3 model: the shortest path prefix whose remainder is empty or one #L<s>[-L<e>] fragment; an
// out-of-range fragment (s < 1, e < s, or not a safe integer) is dropped but the path is kept.
const parseModel = (target: string) => {
  const u = target.replace(/^</, '').replace(/>$/, '');
  const dec = (p: string) => p.replace(/%(25|3C|3E)/gi, (c) => ({ '%25': '%', '%3C': '<', '%3E': '>' })[c.toUpperCase()]!);
  for (let k = 0; k <= u.length; k++) {
    const m = /^(?:#L(\d+)(?:-L(\d+))?)?$/.exec(u.slice(k));
    if (!m) {continue;}
    if (k === 0) {return null;}
    if (!m[1]) {return { path: dec(u.slice(0, k)) };}
    const [s, e] = [BigInt(m[1]), BigInt(m[2] ?? m[1])];
    return s >= 1n && e >= s && e <= MAX ? { path: dec(u.slice(0, k)), lines: { start: Number(s), end: Number(e) } } : { path: dec(u.slice(0, k)) };
  }
  return null;
};
const refModel = (r: Ref) => {
  const path = r.path.replace(/\\/g, '/').replace(/[\x00-\x1f\x7f[\]`]/g, '_');
  const { start, end } = r.lines ?? { start: 1, end: 1 };
  const target = [...path].map((c) => ({ '%': '%25', '<': '%3C', '>': '%3E' })[c] ?? c).join('') + (start === end ? `#L${start}` : `#L${start}-L${end}`);
  const wrapped = /[ ()]/.test(target) ? `<${target}>` : target;
  const suffix = r.lines ? `:${start}${start === end ? '' : '-' + end}` : '';
  const raw = r.wrap ? `<${r.tpath}${r.frag}>` : r.tpath + r.frag;
  return { link: `[@${path}${suffix}](${wrapped})`, path, lines: { start, end }, raw, parsedRaw: parseModel(raw) };
};
const roundTrip = (r: { path: string; lines?: Lines }) => {
  const link = formatFileRef(r.path, r.lines);
  return { link, parsed: parseFileRefTarget(/^\[@.*?\]\((.*)\)$/s.exec(link)?.[1] ?? '') };
};
oracleProperty({
  id: 'file reference format and round trip',
  law: { statement: 'F1, F2 and F3 in the file header.', authority: 'fileRef.ts doc comments', limits: 'Formatted lines satisfy 1 <= start <= end; parse unwraps a leading < and a trailing > independently.' },
  owns: ['src/domain/references/fileRef.ts'],
  work: { ratio: 1.02 },
  histories: { arbitrary: refArb, runs: 300, fixedSeeds: [1, 2] },
  model: refModel,
  driver: (p, observe) => {
    observe('ref', attempt(() => roundTrip(p)));
    observe('raw', attempt(() => parseFileRefTarget(refModel(p).raw)));
  },
  check: (_p, obs, e) => {
    const v = obs[0]!.value as ReturnType<typeof roundTrip>;
    return (
      differs('ref', 'F1', v.link, e.link) ??
      differs('ref', 'F2', v.parsed, e.path ? { path: e.path, lines: e.lines } : null) ??
      differs('raw', 'F3', obs[1]!.value, e.parsedRaw) ??
      pass
    );
  },
  calibrations: [{ name: 'target loses its line', law: 'F2', corrupt: (t) => [{ checkpoint: 'ref', value: { ...(t[0]!.value as object), parsed: null } }, t[1]!] }],
});

// Regression (was: '<' or '>' became '_' in the target only, so the link opened another file).
it('a path with < > or % round-trips to the same path', () => {
  for (const path of ['a<b.ts', 'x>y/z.md', '100%.md', 'lit%3C.ts']) {
    const r = roundTrip({ path });
    if (r.parsed?.path !== path) {throw new Error(`${path}: target opens ${r.parsed?.path}`);}
  }
});
