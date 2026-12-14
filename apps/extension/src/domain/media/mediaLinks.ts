// Relinking boards when images move from `.lavagna/media/` into
// `.lavagna/media/images/`. Pure — no vscode, no fs.

import { isCleanableMediaName } from './unusedMedia';

/** The folder new images go to, under `.lavagna/media/`. */
export const IMAGES_DIR = 'images';

/** Directly in `.lavagna/media/` (images saved before `images/` existed), or in `images/`. */
export type MediaFolder = 'loose' | 'images';

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * Every way a board may spell `name`: each character as itself (any case),
 * markdown-escaped when ASCII punctuation, or percent-encoded as UTF-8; in
 * composed and decomposed Unicode.
 */
function namePattern(name: string): string {
  return [...new Set([name.normalize('NFC'), name.normalize('NFD')])]
    .map((form) =>
      [...form]
        .map((ch) => {
          const encoded = [...new TextEncoder().encode(ch)].map((b) => `%${b.toString(16).padStart(2, '0')}`).join('');
          const escaped = /[!-/:-@[-`{-~]/.test(ch) ? `|\\\\${escapeRegExp(ch)}` : '';
          return `(?:${escapeRegExp(ch)}${escaped}|${encoded})`;
        })
        .join(''),
    )
    .join('|');
}

/**
 * Where to insert `images/` in `text` so each link to one of `names` through
 * `media/` points into `images/`. A link starts a target — after `(`, `<`, a
 * quote, `=` or whitespace — as `media/`, `./media/` or `(../)*.lavagna/media/`,
 * and the name ends it (`)`, `>`, a quote, `?`, `#`, `|`, `]`, whitespace or the
 * end follows). So `foo-media/x.png`, `docs/media/x.png` and
 * `media/images/x.png` are left alone, and a second run changes nothing.
 */
export function mediaLinkInsertions(text: string, names: readonly string[]): number[] {
  const images = names.filter(isCleanableMediaName);
  if (images.length === 0) {
    return [];
  }
  const link = new RegExp(
    `(?<=^|[\\s(<"'=])((?:\\./|(?:\\.\\./)*\\.lavagna/)?media/)(?:${images.map(namePattern).join('|')})(?=$|[\\s)>"'?#|\\]])`,
    'giu',
  );
  return [...text.matchAll(link)].map((match) => (match.index ?? 0) + match[1].length);
}

/** Characters that can't be part of a file name in a link (as in unusedMedia). */
const EDGE = `[\\s/\\\\()[\\]<>"'\`|?#=,;]`;

/**
 * The `names` that `text` still mentions other than right after `images/` —
 * as a whole word, in any spelling. Before a loose original goes, this catches
 * a link the rewrite did not reach (`../media/x.png`, prose).
 */
export function mentionedOutsideImages(text: string, names: readonly string[]): string[] {
  return names.filter((name) =>
    new RegExp(`(?<=^|${EDGE})(?<!images/)(?:${namePattern(name)})(?=$|${EDGE})`, 'iu').test(text),
  );
}

/** `text` with every link to one of `names` pointed into `media/images/`. */
export function rewriteMediaLinks(text: string, names: readonly string[]): string {
  let out = '';
  let last = 0;
  for (const offset of mediaLinkInsertions(text, names)) {
    out += `${text.slice(last, offset)}${IMAGES_DIR}/`;
    last = offset;
  }
  return out + text.slice(last);
}
