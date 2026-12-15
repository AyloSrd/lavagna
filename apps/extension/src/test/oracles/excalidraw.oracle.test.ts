// Oracle for how the Excalidraw panel stores its scene and saves it.
//
// Laws (authority: the doc comments in domain/excalidraw/scene.ts and
// application/usecases/excalidraw.ts, and CLAUDE.md's "nothing is overwritten"):
//  1. sanitizeScene drops iframe/embeddable elements, every customData and all
//     appState but 4 typed keys; it keeps other elements as they are; it is idempotent.
//  2. parseSceneText(sceneText(s)) equals s; a scene over 100k elements or 10M chars is refused.
//  3. fileNameFor/parseFileName round-trip, accept exactly `<id>.<ext>` and never yield a path separator or "..".
//  4. History: whatever the saves, injected write failures, retries, reopens, read-only sessions and
//     external edits, the disk holds the last scene written successfully, each image is written once and
//     never overwritten, images the live scene uses are never trashed, a read-only session writes nothing.
//  5. relativeLink resolves back to the target and holds no raw ( ) [ ] # ? space or stray %.
import { posix } from 'node:path';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import fc from 'fast-check';
import { ExcalidrawStorePort } from '../../application/ports/ExcalidrawStorePort';
import { openScene, saveScene, SceneSession } from '../../application/usecases/excalidraw';
import { fileNameFor, parseFileName, parseSceneText, relativeLink, sanitizeScene, sceneText } from '../../domain/excalidraw/scene';

type Obj = Record<string, unknown>;
const isO = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/svg+xml': 'svg' };
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const OWN = /^([A-Za-z0-9_-]{1,64})\.(png|jpg|gif|webp|bmp|svg)$/;
const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const KEEP: Record<string, (v: unknown) => boolean> = { viewBackgroundColor: (v) => typeof v === 'string', gridSize: finite, gridStep: finite, gridModeEnabled: (v) => typeof v === 'boolean' };

/** The naive model of sanitizeScene: filter, strip customData, copy four typed appState keys. */
function expectScene(raw: unknown): Obj | null {
  if (!isO(raw) || !Array.isArray(raw.elements)) { return null; }
  const elements = raw.elements
    .filter((e) => isO(e) && typeof e.type === 'string' && typeof e.id === 'string' && !['iframe', 'embeddable'].includes(e.type))
    .map((e) => Object.fromEntries(Object.entries(e as Obj).filter(([k]) => k !== 'customData')));
  const src = isO(raw.appState) ? raw.appState : {};
  return { elements, appState: Object.fromEntries(Object.entries(KEEP).filter(([k, ok]) => ok(src[k])).map(([k]) => [k, src[k]])) };
}

/** A law over a pure function: one run observation compared with a naive model. */
function pureLaw<H>(id: string, statement: string, arbitrary: fc.Arbitrary<H>, run: (h: H) => unknown, model: (h: H) => unknown) {
  oracleProperty({
    id, law: { statement, authority: 'doc comments in scene.ts', limits: 'generated values only; see the file header' },
    owns: ['src/domain/excalidraw/scene.ts', 'src/application/usecases/excalidraw.ts'],
    histories: { arbitrary, runs: 150, fixedSeeds: [1] },
    model: (h) => model(h), driver: (h, observe) => observe('result', (() => { try { return run(h); } catch (e) { return { threw: String(e) }; } })()),
    check: (h, trace, expected) => differs('result', id, trace[0]?.value, expected) ?? pass,
  });
}

const element = fc.oneof(
  fc.record({ id: fc.constantFrom('a', 'b'), type: fc.constantFrom('rectangle', 'text', 'iframe', 'embeddable', 'image'), customData: fc.constant({ html: '<b>' }), isDeleted: fc.boolean(), n: fc.integer() }, { requiredKeys: [] }),
  fc.constantFrom(null, 5, 'x', []),
);
const num = fc.oneof(fc.integer(), fc.constantFrom(NaN, Infinity, -Infinity));
const appState = fc.oneof(
  fc.record({ viewBackgroundColor: fc.oneof(fc.string(), fc.integer()), gridSize: num, gridStep: num, gridModeEnabled: fc.oneof(fc.boolean(), fc.string()), scrollX: fc.integer(), zoom: fc.constant({ value: 2 }) }, { requiredKeys: [] }),
  fc.constantFrom(null, 3, []),
);
const rawScene = fc.oneof(
  fc.record({ elements: fc.array(element, { maxLength: 6 }), appState }, { requiredKeys: ['elements'] }),
  fc.constantFrom(null, 7, 'x', [], {}, { elements: 'no' }),
);

pureLaw('sanitize', 'sanitizeScene keeps only the allowed, unchanged parts of a scene and is idempotent', rawScene,
  (raw) => { const once = sanitizeScene(raw); return { once, twice: sanitizeScene(once) }; },
  (raw) => ({ once: expectScene(raw), twice: expectScene(raw) }));
pureLaw('round trip', 'a scene written by sceneText parses back to the sanitized scene, in Excalidraw\'s file envelope; unparsable text is refused', rawScene,
  (raw) => { const s = sanitizeScene(raw) ?? { elements: [], appState: {} }; return { back: parseSceneText(sceneText(s)), file: JSON.parse(sceneText(s)), direct: parseSceneText(JSON.stringify(raw)), bad: parseSceneText(`${JSON.stringify(raw)}}`) }; },
  (raw) => { const s = expectScene(raw) ?? { elements: [], appState: {} }; return { back: s, file: { type: 'excalidraw', version: 2, source: 'lavagna', ...s, files: {} }, direct: expectScene(raw), bad: null }; });

const ids = fc.oneof(fc.stringMatching(ID), fc.constantFrom('a'.repeat(64), 'a'.repeat(65), '', 'a.b', '../x', 'a/b', '..', 'a b'), fc.string());
const names = fc.oneof(fc.string(), fc.tuple(ids, fc.constantFrom('', '.', '..'), fc.constantFrom('png', 'jpg', 'svg', 'jpeg', 'PNG', 'x')).map((t) => t.join('')));
pureLaw('file names', 'fileNameFor and parseFileName round-trip on `<id>.<ext>` and never produce a separator or ..',
  fc.record({ id: ids, mime: fc.constantFrom(...Object.keys(EXT), 'text/html', 'png'), name: names }),
  ({ id, mime, name }) => {
    const file = fileNameFor(id, mime), parsed = parseFileName(name);
    const unsafe = [file, parsed?.id].some((s) => s !== null && s !== undefined && (/[/\\]/.test(s) || s.includes('..')));
    return { file, parsed, back: file && parseFileName(file), unsafe };
  },
  ({ id, mime, name }) => {
    const file = ID.test(id) && EXT[mime] ? `${id}.${EXT[mime]}` : null, m = OWN.exec(name);
    const mimeOf = (ext: string) => Object.keys(EXT).find((k) => EXT[k] === ext);
    return { file, parsed: m ? { id: m[1], mimeType: mimeOf(m[2]) } : null, back: file ? { id, mimeType: mime } : null, unsafe: false };
  });

const seg = fc.constantFrom('a', 'b', 'x y', 'c(1)', 'd#e', 'f?g', 'h[i]', '100%', 'é');
const path = fc.array(seg, { maxLength: 3 });
pureLaw('link', 'relativeLink is the shortest relative path to the target, with no raw ( ) [ ] # ? space or lone %',
  fc.record({ bdir: path, tdir: path, tfile: fc.constantFrom('a', 'x y', 'f.png') }),
  ({ bdir, tdir, tfile }) => {
    const link = relativeLink([...bdir, 'n.md'].join('/'), [...tdir, tfile].join('/'));
    return { link: decodeURIComponent(link), bad: /[()[\] #?]|%(?![0-9A-F]{2})/.test(link) };
  },
  ({ bdir, tdir, tfile }) => {
    let c = 0; // the shared leading directories
    while (c < bdir.length && c < tdir.length && bdir[c] === tdir[c]) { c++; }
    return { link: [...bdir.slice(c).map(() => '..'), ...tdir.slice(c), tfile].join('/'), bad: false };
  });

const limits = [-1, 0, 1].flatMap((delta) => (['elements', 'chars', 'save'] as const).map((kind) => ({ kind, delta })));
const padded = (n: number) => ({ elements: [{ type: 'text', id: 'a', pad: 'x'.repeat(n) }], appState: {} });
const textLen = (n: number) => JSON.stringify({ type: 'excalidraw', version: 2, source: 'lavagna', ...padded(n), files: {} }, null, 2).length;
oracleProperty({
  id: 'limits', law: { statement: 'a scene of 100000 elements or 10000000 chars is read, and a scene text of 10000000 chars is saved; one more is refused', authority: 'scene.ts MAX_ELEMENTS and MAX_SCENE_CHARS', limits: 'only the scene limits' },
  owns: ['src/domain/excalidraw/scene.ts', 'src/application/usecases/excalidraw.ts'], histories: limits, label: (h) => `${h.kind} ${h.delta}`,
  model: (h) => h.delta <= 0,
  driver: async (h, observe) => {
    const store = { writeScene: async () => undefined } as unknown as ExcalidrawStorePort;
    observe('accepted', h.kind === 'elements' ? sanitizeScene({ elements: Array.from({ length: 100_000 + h.delta }, () => ({ id: 'a', type: 'text' })) }) !== null
      : h.kind === 'chars' ? parseSceneText('{"elements":[]}'.padEnd(10_000_000 + h.delta)) !== null
      : await saveScene(store, { text: null, readOnly: false }, padded(10_000_000 + h.delta - textLen(0)), []).then(() => true, () => false));
  },
  check: (h, trace, expected) => differs('accepted', 'limits', trace[0]?.value, expected) ?? pass,
});

// ---- Law 4: history oracle over saveScene/openScene and a fake store, against a naive model.
type Img = { id: string; mime: string; kind: string; tag: number };
type Act = { k: 'save'; els: { fileId: string; deleted: boolean }[]; n: number; files: Img[] } | { k: 'flags'; files: boolean; scene: boolean; read: boolean } | { k: 'open' | 'corrupt' | 'restore' };
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], JPG = [0xff, 0xd8, 0xff], MAX = 4 * 1024 * 1024;
const SVG: Record<string, (t: number) => string> = { svg: (t) => `<svg>${t}`, html: () => '<html></html>', bom: () => '﻿ <svg>', text: () => 'svg' };
function bytesOf(f: Img): Uint8Array {
  const head = SVG[f.kind] ? [...new TextEncoder().encode(SVG[f.kind](f.tag))] : { png: [...PNG, f.tag], jpg: [...JPG, f.tag], junk: [0, 1, 2, f.tag], empty: [] as number[], max: PNG, big: PNG }[f.kind]!;
  const out = new Uint8Array(f.kind === 'max' ? MAX : f.kind === 'big' ? MAX + 1 : head.length);
  out.set(head);
  return out;
}
function valid(f: Img): boolean {
  const b = bytesOf(f), text = new TextDecoder().decode(b);
  if (b.length === 0 || b.length > MAX) { return false; }
  return f.mime === 'image/svg+xml' ? /^\s*</.test(text) && /<svg[\s>]/i.test(text) : (f.mime === 'image/png' ? PNG : JPG).every((x, i) => b[i] === x);
}
const sigOf = (b: Uint8Array) => `${b.length}:${b.subarray(0, 9).join(',')}`;
const nameOf = (f: Img) => `${f.id}.${EXT[f.mime]}`;
const sceneOf = (a: Extract<Act, { k: 'save' }>) => ({ elements: [{ type: 'rectangle', id: 'r', n: a.n }, ...a.els.map((e, i) => ({ type: 'image', id: `e${i}`, fileId: e.fileId, isDeleted: e.deleted }))], appState: { gridSize: a.n } });
const SEED = { 'notes.txt': [1, 2, 3], 'i1.PNG': [1, 2, 3], 'x y.png': [1, 2, 3], 'i1.gif': [1, 2, 3] };

const kinds = fc.oneof({ weight: 6, arbitrary: fc.constantFrom('png', 'jpg') }, { weight: 3, arbitrary: fc.constantFrom('junk', 'empty', 'svg', 'html', 'bom', 'text') }, { weight: 1, arbitrary: fc.constantFrom('max', 'big') });
const img = fc.record({ id: fc.constantFrom('i1', 'i2', 'i3'), mime: fc.constantFrom('image/png', 'image/jpeg', 'image/svg+xml'), kind: kinds, tag: fc.integer({ min: 0, max: 255 }) });
const act: fc.Arbitrary<Act> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ k: fc.constant('save' as const), els: fc.array(fc.record({ fileId: fc.constantFrom('i1', 'i2', 'i3'), deleted: fc.boolean() }), { maxLength: 3 }), n: fc.integer({ min: 0, max: 2 }), files: fc.array(img, { maxLength: 3 }) }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('flags' as const), files: fc.boolean(), scene: fc.boolean(), read: fc.boolean() }) },
  { weight: 3, arbitrary: fc.constantFrom({ k: 'open' as const }, { k: 'corrupt' as const }, { k: 'restore' as const }) },
);

/** The naive model: a Map of written files and the last scene written; one expected snapshot per action. */
function simulate(plan: Act[]) {
  const files = new Map<string, string>(Object.entries(SEED).map(([n, b]) => [n, sigOf(Uint8Array.from(b))]));
  const trash: string[] = [], created: string[] = [];
  let disk: Obj | 'corrupt' | null = null, good: Obj | null = null, key: string | null = null, ro = false, ff = false, fs = false, fr = false, writes = 0;
  return plan.map((a) => {
    let result: unknown = null; const attempts: string[] = [];
    if (a.k === 'flags') { ff = a.files; fs = a.scene; fr = a.read; }
    if (a.k === 'corrupt') { disk = 'corrupt'; }
    if (a.k === 'restore') { disk = good; }
    if (a.k === 'save') {
      const scene = sceneOf(a), refused: string[] = [], failed: string[] = []; let threw = false, failure: unknown = null;
      if (ro) { failed.push(...a.files.map((f) => f.id)); } else {
        for (const f of a.files) {
          if (!valid(f)) { refused.push(f.id); continue; }
          attempts.push(nameOf(f));
          if (ff) { failed.push(f.id); failure ??= { name: nameOf(f), error: 'disk' }; } else if (!files.has(nameOf(f))) { files.set(nameOf(f), sigOf(bytesOf(f))); created.push(nameOf(f)); }
        }
        if (JSON.stringify(scene) !== key) { if (fs) { threw = true; } else { disk = good = scene; key = JSON.stringify(scene); writes++; } }
      }
      const text = ro ? null : disk !== null && disk !== 'corrupt' && JSON.stringify(disk) === JSON.stringify(scene) ? 'disk' : 'other';
      result = threw ? { refused: [], failed: [], threw, failure: null, text: null } : { refused, failed, threw, failure, text };
    }
    if (a.k === 'open') {
      const has = !fr && disk !== null && disk !== 'corrupt';
      ro = fr || disk === 'corrupt'; key = has ? JSON.stringify(disk) : null;
      const live = new Set(has ? (disk as { elements: Obj[] }).elements.filter((e) => e.type === 'image' && !e.isDeleted).map((e) => e.fileId) : []);
      const own = [...files.keys()].filter((n) => OWN.test(n)), loaded = own.filter((n) => has && live.has(OWN.exec(n)![1]));
      for (const n of own.filter((n) => has && !loaded.includes(n))) { trash.push(n); files.delete(n); }
      result = { problem: fr ? 'thrown' : disk === 'corrupt' ? 'unreadable' : null, loaded: loaded.map((n) => `${n}@${files.get(n)}`).sort(), scene: has ? disk : null, text: has ? 'disk' : null };
    }
    return { result, disk, files: [...files].sort(), trash: [...trash], created: [...created], attempts, writes };
  });
}

oracleProperty({
  id: 'saves', law: { statement: 'law 4 in the file header', authority: 'usecases/excalidraw.ts doc comments; CLAUDE.md (nothing is overwritten or lost silently)', limits: 'PNG, JPEG and SVG only; the fake store honours the port; one panel; no symlinks' },
  owns: ['src/application/usecases/excalidraw.ts', 'src/domain/excalidraw/scene.ts'],
  histories: { arbitrary: fc.array(act, { maxLength: 14 }), runs: 150, fixedSeeds: [1] },
  model: (plan) => simulate(plan),
  driver: async (plan, observe) => {
    const dir = new Map<string, Uint8Array>(Object.entries(SEED).map(([n, b]) => [n, Uint8Array.from(b)]));
    let scene: string | null = null, good: string | null = null, ff = false, fs = false, fr = false, writes = 0, attempts: string[] = [];
    const created: string[] = [], trash: string[] = [];
    const store: ExcalidrawStorePort = {
      readScene: async () => { if (fr) { throw new Error('disk'); } return scene; },
      writeScene: async (t) => { if (fs) { throw new Error('disk'); } scene = good = t; writes++; },
      listFiles: async () => [...dir.keys()],
      readFile: async (n) => dir.get(n) ?? null,
      writeFileOnce: async (n, b) => { attempts.push(n); if (ff) { throw new Error('disk'); } if (dir.has(n)) { return false; } dir.set(n, b); created.push(n); return true; },
      trashFile: async (n) => { trash.push(n); dir.delete(n); },
    };
    let session: SceneSession = { text: null, readOnly: false };
    const seen = (t: string | null) => (t === null ? null : t === scene ? 'disk' : 'other');
    for (const a of plan) {
      let result: unknown = null; attempts = [];
      if (a.k === 'flags') { ff = a.files; fs = a.scene; fr = a.read; }
      if (a.k === 'corrupt') { scene = 'not json'; }
      if (a.k === 'restore') { scene = good; }
      try {
        if (a.k === 'save') {
          const r = await saveScene(store, session, parseSceneText(JSON.stringify(sceneOf(a)))!, a.files.map((f) => ({ id: f.id, mimeType: f.mime, bytes: bytesOf(f) })));
          session = { ...session, text: r.text };
          result = { refused: r.refused, failed: r.failed, threw: false, failure: r.failure ? { name: r.failure.name, error: (r.failure.error as Error).message } : null, text: seen(r.text) };
        }
        if (a.k === 'open') {
          const o = await openScene(store);
          session = { text: o.text, readOnly: o.problem !== undefined };
          result = { problem: o.problem === undefined ? null : /disk/.test(o.problem) ? 'thrown' : 'unreadable', loaded: o.files.map((f) => `${f.id}.${EXT[f.mimeType]}@${sigOf(f.bytes)}`).sort(), scene: o.scene, text: seen(o.text) };
        }
      } catch (e) { result = a.k === 'save' ? { refused: [], failed: [], threw: true, failure: null, text: null } : { threw: String(e) }; }
      let parsed: unknown = scene; try { parsed = scene === null ? null : (({ elements, appState }) => ({ elements, appState }))(JSON.parse(scene)); } catch { parsed = 'corrupt'; }
      observe('step', { result, disk: parsed, files: [...dir].map(([n, b]) => [n, sigOf(b)]).sort(), trash: [...trash], created: [...created], attempts, writes });
    }
  },
  check: (plan, trace, expected) => {
    for (const [i, o] of trace.entries()) {
      const got = o.value as ReturnType<typeof simulate>[number], want = expected[i], at = `after action ${i} (${plan[i].k})`;
      const v = differs('step', 'the result of each call matches the model', got.result, want.result, at) ?? differs('step', 'the disk scene is the last scene written successfully', got.disk, want.disk, at)
        ?? differs('step', 'images are written once, never overwritten, validated first', [got.created, got.attempts, got.writes], [want.created, want.attempts, want.writes], at)
        ?? differs('step', 'files that a live element uses are never trashed; the rest are', [got.files, got.trash], [want.files, want.trash], at);
      if (v) { return v; }
    }
    return pass;
  },
});
