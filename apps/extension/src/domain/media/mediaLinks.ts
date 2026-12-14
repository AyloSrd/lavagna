// Moving images from `.lavagna/media/` into `.lavagna/media/images/`, and
// relinking the boards that point at them. Pure — no vscode, no fs.

import { isCleanableMediaName } from './unusedMedia';

/** The folder new images go to, under `.lavagna/media/`. */
export const IMAGES_DIR = 'images';

/** One spelling for comparing: composed Unicode, lower case (as unusedMedia does). */
const fold = (text: string): string => text.normalize('NFC').toLowerCase();

export interface ImageMigrationPlan {
  /** Loose images to move into `images/`. */
  move: string[];
  /** Loose images whose name is already taken in `images/`; left where they are. */
  collisions: string[];
}

/**
 * Which of `looseFiles` (plain files directly in `.lavagna/media/`) move into
 * `images/`. Only image names do — never dotfiles or anything else. A name
 * already in `images/` is a collision, compared without case or Unicode form
 * since macOS would treat `A.png` and `a.png` as one file.
 */
export function planImageMigration(looseFiles: readonly string[], imageFiles: readonly string[]): ImageMigrationPlan {
  const taken = new Set(imageFiles.map(fold));
  const plan: ImageMigrationPlan = { move: [], collisions: [] };
  for (const name of looseFiles) {
    if (!isCleanableMediaName(name)) {
      continue;
    }
    (taken.has(fold(name)) ? plan.collisions : plan.move).push(name);
  }
  return plan;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * A pattern for every way a board may spell `name`: each character as itself
 * (any case), markdown-escaped (`\_`) when it is ASCII punctuation, or
 * percent-encoded as UTF-8 (`%C3%A9`); in composed and decomposed Unicode.
 */
function namePattern(name: string): string {
  const forms = new Set([name.normalize('NFC'), name.normalize('NFD')]);
  return [...forms]
    .map((form) =>
      [...form]
        .map((ch) => {
          const alternatives = [escapeRegExp(ch)];
          if (/[!-/:-@[-`{-~]/.test(ch)) {
            alternatives.push(`\\\\${escapeRegExp(ch)}`);
          }
          const encoded = [...new TextEncoder().encode(ch)].map((b) => `%${b.toString(16).padStart(2, '0')}`).join('');
          alternatives.push(encoded);
          return `(?:${alternatives.join('|')})`;
        })
        .join(''),
    )
    .join('|');
}

/**
 * Where to insert `images/` in `text` so every link to one of `movedNames`
 * that went through `media/` points into `images/` instead. Offsets ascending.
 *
 * A link is `media/<name>` that starts a link target — after `(`, `<`, a
 * quote, `=` or whitespace — optionally spelled `./media/…` or
 * `(../)*.lavagna/media/…`, and ends at the name: a `)`, `>`, quote, `?`, `#`,
 * `|`, `]`, whitespace or the end follows. So `foo-media/x.png`,
 * `docs/media/x.png` and `media/images/x.png` are not touched, and running it
 * again on its own output changes nothing.
 */
export function mediaLinkInsertions(text: string, movedNames: readonly string[]): number[] {
  const names = movedNames.filter(isCleanableMediaName);
  if (names.length === 0) {
    return [];
  }
  const anyName = [...names].sort((a, b) => b.length - a.length).map(namePattern).join('|');
  const link = new RegExp(
    `(?<=^|[\\s(<"'=])((?:\\./|(?:\\.\\./)*\\.lavagna/)?media/)(?:${anyName})(?=$|[\\s)>"'?#|\\]])`,
    'giu',
  );
  const offsets: number[] = [];
  for (const match of text.matchAll(link)) {
    offsets.push((match.index ?? 0) + match[1].length);
  }
  return offsets;
}

/** `text` with every link to one of `movedNames` pointed into `media/images/`. */
export function rewriteMediaLinks(text: string, movedNames: readonly string[]): string {
  let out = '';
  let last = 0;
  for (const offset of mediaLinkInsertions(text, movedNames)) {
    out += `${text.slice(last, offset)}${IMAGES_DIR}/`;
    last = offset;
  }
  return out + text.slice(last);
}
