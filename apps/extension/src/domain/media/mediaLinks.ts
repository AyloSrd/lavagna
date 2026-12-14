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

/** The one prefix that exempts a mention: exactly `media/images/`, `/` possibly percent-encoded. */
const IN_IMAGES = /media(?:\/|%2F)images(?:\/|%2F)$/;

/**
 * The `names` that `text` still mentions other than right after `media/images/`
 * — in any spelling, not inside a longer word (letters, digits, `-`; a `_` or
 * `.` around it still counts, as in `_x.png_` or `see x.png.`). Before a loose
 * original goes, this catches what the rewrite did not reach (`../media/x.png`,
 * prose). It errs towards keeping.
 */
export function mentionedOutsideImages(text: string, names: readonly string[]): string[] {
  return names.filter((name) => {
    const mention = new RegExp(`(?:(?<![\\p{L}\\p{N}-])|(?<=%2F))(?:${namePattern(name)})(?![\\p{L}\\p{N}-])`, 'giu');
    return [...text.matchAll(mention)].some(
      (match) => !IN_IMAGES.test(text.slice(Math.max(0, (match.index ?? 0) - 20), match.index).replace(/%2f/g, '%2F')),
    );
  });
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
