// Mermaid `erDiagram` ↔ an editable model. Pure — no vscode, no DOM.
//
// The fence is the source of truth. The subset below round-trips exactly
// (whitespace and attribute-block layout aside); anything else — `direction`,
// entity aliases `a["Alias"]`, `classDef` / `style` / `:::`, word cardinalities
// (`one or more`), quoted entity names, unknown lines — returns null so the
// block opens read-only instead of being silently rewritten. That includes
// `%%` comment lines: the model has nowhere to keep them, so an edit would
// drop them.
//
//   erDiagram
//     A ||--o{ B : label            cardinality · `--` identifying / `..` not · label (word or "quoted")
//     A {                           attribute block (or `A {}`), or a bare `A` line
//       type name PK, FK "comment"  keys and comment optional
//     }

import { mermaidKindOf } from './sequence';

export type Cardinality = 'zeroOrOne' | 'exactlyOne' | 'zeroOrMore' | 'oneOrMore';
export type ErKey = 'PK' | 'FK' | 'UK';

export interface ErAttribute { type: string; name: string; keys: ErKey[]; comment?: string; }
export interface ErEntity { name: string; attributes: ErAttribute[]; }
export interface ErRelationship {
  from: string;
  to: string;
  /** Cardinality at the `from` end (left token) and at the `to` end (right token). */
  left: Cardinality;
  right: Cardinality;
  /** `--` (identifying) or `..` (non-identifying). */
  identifying: boolean;
  label: string;
}
export interface ErData { entities: ErEntity[]; relationships: ErRelationship[]; }

export const CARDINALITIES: Cardinality[] = ['exactlyOne', 'zeroOrOne', 'oneOrMore', 'zeroOrMore'];
export const CARDINALITY_LABELS: Record<Cardinality, string> = {
  exactlyOne: 'Exactly one',
  zeroOrOne: 'Zero or one',
  oneOrMore: 'One or more',
  zeroOrMore: 'Zero or more',
};
export const ER_KEYS: ErKey[] = ['PK', 'FK', 'UK'];

const LEFT: Record<Cardinality, string> = { zeroOrOne: '|o', exactlyOne: '||', zeroOrMore: '}o', oneOrMore: '}|' };
const RIGHT: Record<Cardinality, string> = { zeroOrOne: 'o|', exactlyOne: '||', zeroOrMore: 'o{', oneOrMore: '|{' };
const invert = (m: Record<Cardinality, string>) =>
  new Map(Object.entries(m).map(([k, v]) => [v, k as Cardinality]));
const LEFT_OF = invert(LEFT);
const RIGHT_OF = invert(RIGHT);

const NAME = '[A-Za-z_][A-Za-z0-9_-]*';
const WORD = '[A-Za-z_][A-Za-z0-9_\\-\\[\\]()]*';
const KEY = '(?:PK|FK|UK)';
// Every whitespace run is followed by a token that cannot start with
// whitespace, so a long run fails in linear time (see redos.test.ts).
const REL_RE = new RegExp(
  `^(${NAME})\\s*(\\|o|\\|\\||\\}o|\\}\\|)(--|\\.\\.)(o\\||\\|\\||o\\{|\\|\\{)\\s*(${NAME})\\s*:\\s*(?:"([^"]*)"|([^\\s"]+))$`,
);
const ATTR_RE = new RegExp(`^(${WORD})\\s+(${WORD})(?:\\s+(${KEY}(?:\\s*,\\s*${KEY})*))?(?:\\s+"([^"]*)")?$`);
const OPEN_RE = new RegExp(`^(${NAME})\\s*\\{$`);
const EMPTY_RE = new RegExp(`^(${NAME})\\s*\\{\\s*\\}$`);
const BARE_RE = new RegExp(`^${NAME}$`);
const IDENT_RE = new RegExp(`^${NAME}$`);
const BARE_LABEL_RE = /^[A-Za-z0-9_-]+$/;
const UNSUPPORTED = /^(direction|classDef|class|style|title|accTitle|accDescr)(?=[\s:]|$)/;
const MAX_FENCE_BYTES = 100_000;
const MAX_ITEMS = 2000;

export const EMPTY_ER: ErData = { entities: [], relationships: [] };

/** First meaningful line is `erDiagram`. */
export function isErDiagram(text: string): boolean {
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line && !line.startsWith('%%')) {
      return /^erDiagram\b/.test(line);
    }
  }
  return false;
}

export function parseEr(text: string): ErData | null {
  if (!text.trim()) {
    return { entities: [], relationships: [] };
  }
  if (text.length > MAX_FENCE_BYTES) {
    return null;
  }
  const data: ErData = { entities: [], relationships: [] };
  const byName = new Map<string, ErEntity>();
  const entity = (name: string): ErEntity => {
    let e = byName.get(name);
    if (!e) {
      e = { name, attributes: [] };
      byName.set(name, e);
      data.entities.push(e);
    }
    return e;
  };
  let sawHeader = false;
  let open: ErEntity | null = null;

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) {
      continue;
    }
    if (line.startsWith('%%')) {
      return null; // a comment would be lost on the first edit
    }
    if (!sawHeader) {
      if (line !== 'erDiagram') {
        return null;
      }
      sawHeader = true;
      continue;
    }
    if (data.entities.length + data.relationships.length > MAX_ITEMS) {
      return null;
    }
    if (open) {
      if (line === '}') {
        open = null;
        continue;
      }
      const a = ATTR_RE.exec(line);
      if (!a) {
        return null;
      }
      const keys = a[3] ? a[3].split(',').map((k) => k.trim() as ErKey) : [];
      open.attributes.push({
        type: a[1],
        name: a[2],
        keys: ER_KEYS.filter((k) => keys.includes(k)),
        ...(a[4] !== undefined ? { comment: a[4] } : {}),
      });
      if (open.attributes.length > MAX_ITEMS) {
        return null;
      }
      continue;
    }
    if (UNSUPPORTED.test(line)) {
      return null;
    }
    const r = REL_RE.exec(line);
    if (r) {
      entity(r[1]);
      entity(r[5]);
      data.relationships.push({
        from: r[1],
        to: r[5],
        left: LEFT_OF.get(r[2])!,
        right: RIGHT_OF.get(r[4])!,
        identifying: r[3] === '--',
        label: r[6] ?? r[7],
      });
      continue;
    }
    const o = OPEN_RE.exec(line);
    if (o) {
      open = entity(o[1]);
      continue;
    }
    const empty = EMPTY_RE.exec(line);
    if (empty || BARE_RE.test(line)) {
      entity(empty ? empty[1] : line);
      continue;
    }
    return null; // unrecognised line — refuse rather than drop it
  }
  if (!sawHeader || open || data.entities.length + data.relationships.length > MAX_ITEMS) {
    return null;
  }
  // A relationship can name an entity `class` or `style` mid-line; written back,
  // that name starts a line the parser refuses. Refuse it here instead.
  return data.entities.some((e) => UNSUPPORTED.test(e.name)) ? null : data;
}

/** Text safe inside a mermaid quoted string: no `"`, one line. */
export function clean(text: string): string {
  return text.replace(/"/g, "'").replace(/\s+/g, ' ').trim();
}

/** Canonical text: relationships, then attribute blocks, then lone entities. */
export function toEr(data: ErData): string {
  const lines = ['erDiagram'];
  const related = new Set<string>();
  for (const r of data.relationships) {
    related.add(r.from).add(r.to);
    const label = clean(r.label);
    const text = BARE_LABEL_RE.test(label) ? label : `"${label}"`;
    lines.push(`  ${r.from} ${LEFT[r.left]}${r.identifying ? '--' : '..'}${RIGHT[r.right]} ${r.to} : ${text}`);
  }
  for (const e of data.entities) {
    if (e.attributes.length) {
      lines.push(`  ${e.name} {`);
      for (const a of e.attributes) {
        const keys = ER_KEYS.filter((k) => a.keys.includes(k)).join(', ');
        const comment = a.comment !== undefined ? ` "${clean(a.comment)}"` : '';
        lines.push(`    ${a.type} ${a.name}${keys ? ` ${keys}` : ''}${comment}`);
      }
      lines.push('  }');
    } else if (!related.has(e.name)) {
      lines.push(`  ${e.name}`);
    }
  }
  return lines.join('\n');
}

/** Coerce typed text into a valid entity name, attribute type or attribute name. */
export function toIdent(text: string, fallback: string, kind: 'name' | 'word' = 'name'): string {
  const allowed = kind === 'name' ? /[^A-Za-z0-9_-]/g : /[^A-Za-z0-9_\-[\]()]/g;
  const out = text.trim().replace(/\s+/g, '_').replace(allowed, '');
  const valid = kind === 'name' ? IDENT_RE : new RegExp(`^${WORD}$`);
  return valid.test(out) && !UNSUPPORTED.test(out) && !/^(PK|FK|UK)$/.test(out) ? out : fallback;
}

/**
 * `attr` with `patch` applied the way the editor edits it: type and name kept
 * to identifiers (else unchanged), and a comment cleaned to what the fence can
 * hold; a comment that cleans to nothing is removed.
 */
export function patchAttribute(attr: ErAttribute, patch: Partial<ErAttribute>): ErAttribute {
  const next: ErAttribute = {
    ...attr,
    ...patch,
    type: patch.type !== undefined ? toIdent(patch.type, attr.type, 'word') : attr.type,
    name: patch.name !== undefined ? toIdent(patch.name, attr.name, 'word') : attr.name,
  };
  if ('comment' in patch) {
    const comment = clean(patch.comment ?? '');
    if (comment) {
      next.comment = comment;
    } else {
      delete next.comment;
    }
  }
  return next;
}

/** `base`, or `base_2`, `base_3`… — the first not already an entity. */
export function uniqueEntityName(data: ErData, base: string): string {
  const used = new Set(data.entities.map((e) => e.name));
  let name = base;
  for (let i = 2; used.has(name); i++) {
    name = `${base}_${i}`;
  }
  return name;
}

export function renameEntity(data: ErData, from: string, to: string): ErData {
  return {
    entities: data.entities.map((e) => (e.name === from ? { ...e, name: to } : e)),
    relationships: data.relationships.map((r) => ({
      ...r,
      from: r.from === from ? to : r.from,
      to: r.to === from ? to : r.to,
    })),
  };
}

export function removeEntities(data: ErData, names: string[]): ErData {
  return {
    entities: data.entities.filter((e) => !names.includes(e.name)),
    relationships: data.relationships.filter((r) => !names.includes(r.from) && !names.includes(r.to)),
  };
}

/** Which visual editor a mermaid fence opens in. */
export function mermaidEditorFor(text: string): 'er' | 'sequence' | 'flow' {
  return isErDiagram(text) ? 'er' : mermaidKindOf(text) === 'sequence' ? 'sequence' : 'flow';
}
