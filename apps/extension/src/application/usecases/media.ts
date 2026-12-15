import { IMAGES_DIR, mediaLinkInsertions, mentionedOutsideImages } from '../../domain/media/mediaLinks';
import { findUnusedMedia, isCleanableMediaName } from '../../domain/media/unusedMedia';
import { BoardRepositoryPort } from '../ports/BoardRepositoryPort';
import { MediaPort } from '../ports/MediaPort';

/** How Clean Unused Media names a file in `images/`; a loose file is its bare name. */
const IMAGES_PREFIX = `${IMAGES_DIR}/`;

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Images in `.lavagna/media/images/` (as `images/<name>`) and, until migrated,
 * directly in `.lavagna/media/`, that no board in `.lavagna/` mentions. A board
 * that can't be read or listed fails the whole check — its links are unknown,
 * so no image can be called unused.
 */
export async function findUnusedMediaFiles(
  media: MediaPort,
  boards: BoardRepositoryPort,
): Promise<string[]> {
  const loose = (await media.listFiles()).filter(isCleanableMediaName);
  const images = (await media.listFiles('images')).filter(isCleanableMediaName);
  if (loose.length === 0 && images.length === 0) {
    return [];
  }
  const texts = await Promise.all((await boards.listAll()).map((board) => boards.readText(board)));
  return [...findUnusedMedia(images, texts).map((name) => IMAGES_PREFIX + name), ...findUnusedMedia(loose, texts)];
}

export interface MediaCleanup {
  trashed: string[];
  failed: { name: string; reason: string }[];
}

/**
 * Move `confirmed` to the trash — but only the names that are still unused
 * now, since a board may have changed while the user was reading the prompt.
 */
export async function trashUnusedMedia(
  media: MediaPort,
  boards: BoardRepositoryPort,
  confirmed: readonly string[],
): Promise<MediaCleanup> {
  const stillUnused = new Set(await findUnusedMediaFiles(media, boards));
  const result: MediaCleanup = { trashed: [], failed: [] };
  for (const name of confirmed) {
    if (!stillUnused.has(name)) {
      continue;
    }
    try {
      const inImages = name.startsWith(IMAGES_PREFIX);
      await media.trash(inImages ? name.slice(IMAGES_PREFIX.length) : name, inImages ? 'images' : 'loose');
      result.trashed.push(name);
    } catch (error) {
      result.failed.push({ name, reason: reasonOf(error) });
    }
  }
  return result;
}

/**
 * Loose images the migration can move: all but those whose name `images/`
 * already holds with other bytes — Move can't resolve those, so they are not
 * offered again.
 */
export async function findLooseImages(media: MediaPort): Promise<string[]> {
  const loose = (await media.listFiles()).filter(isCleanableMediaName);
  const twins = await Promise.all(loose.map((name) => media.imageTwin(name)));
  return loose.filter((_, i) => twins[i] !== 'different');
}

export interface ImageMigration {
  /** In `images/` and relinked; `kept` of them still have their loose original; `skipped` clash with a different file. */
  moved: string[];
  kept: string[];
  skipped: string[];
  failed: { name: string; reason: string }[];
  boardsUpdated: string[];
  boardsUnsaved: string[];
  boardsFailed: { name: string; reason: string }[];
}

/**
 * Copy the loose images into `images/`, relink the boards, and remove the
 * originals only once every board is relinked and saved, so no link on disk
 * points at a missing file; else a later run, finding identical copies,
 * finishes. Boards are listed first: if that fails nothing is copied.
 */
export async function migrateLooseImages(media: MediaPort, boards: BoardRepositoryPort): Promise<ImageMigration> {
  const loose = (await media.listFiles()).filter(isCleanableMediaName);
  const all = await boards.listAll();
  const r: ImageMigration = { moved: [], kept: [], skipped: [], failed: [], boardsUpdated: [], boardsUnsaved: [], boardsFailed: [] };
  for (const name of loose) {
    try {
      ((await media.copyToImages(name)) ? r.moved : r.skipped).push(name);
    } catch (error) {
      r.failed.push({ name, reason: reasonOf(error) });
    }
  }
  if (r.moved.length === 0) {
    return r;
  }
  for (const board of all) {
    try {
      const { inserted, dirty } = await media.insertInBoard(board, IMAGES_PREFIX, (text) => mediaLinkInsertions(text, r.moved));
      if (inserted > 0) {
        r.boardsUpdated.push(board.name);
      }
      if (dirty) {
        r.boardsUnsaved.push(board.name);
      }
    } catch (error) {
      r.boardsFailed.push({ name: board.name, reason: reasonOf(error) });
    }
  }
  if (r.boardsFailed.length > 0 || r.boardsUnsaved.length > 0) {
    r.kept = [...r.moved];
    return r;
  }
  // Read the boards again: a name still linked outside `images/` keeps its original.
  let texts: string[];
  try {
    texts = await Promise.all(all.map((board) => boards.readText(board)));
  } catch {
    r.kept = [...r.moved];
    return r;
  }
  const linked = new Set(texts.flatMap((text) => mentionedOutsideImages(text, r.moved)));
  for (const name of r.moved) {
    if (linked.has(name)) {
      r.kept.push(name);
      continue;
    }
    try {
      await media.removeLoose(name);
    } catch (error) {
      r.kept.push(name);
      r.failed.push({ name, reason: `copied, but the original stays: ${reasonOf(error)}` });
    }
  }
  return r;
}
