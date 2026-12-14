import { Board } from '../../domain/boards/board';
import { IMAGES_DIR, mediaLinkInsertions, planImageMigration } from '../../domain/media/mediaLinks';
import { findUnusedMedia, isCleanableMediaName } from '../../domain/media/unusedMedia';
import { BoardRepositoryPort } from '../ports/BoardRepositoryPort';
import { MediaPort } from '../ports/MediaPort';

/**
 * The `.lavagna/media/images/` side of the media folder, next to MediaPort's
 * loose files: where new images go, and the move of the old ones into it.
 */
export interface ImageFolderPort {
  /** Names of the plain files directly in `.lavagna/media/images/` (no folders, no links); empty when it doesn't exist. */
  listImageFiles(): Promise<string[]>;
  /** Move `.lavagna/media/images/<name>` to the trash. Refuses anything but an image file directly in that folder. */
  trashImage(name: string): Promise<void>;
  /**
   * Move the loose image `.lavagna/media/<name>` to `.lavagna/media/images/<name>`,
   * creating `images/`. Resolves 'exists', having changed nothing, when the
   * target name is taken; never overwrites.
   */
  moveToImages(name: string): Promise<'moved' | 'exists'>;
  /**
   * Insert `text` into `board` at the offsets `plan` returns for its current
   * text — what the editor holds when it is open. 'unchanged' when there were
   * none; 'unsaved' when the edit is applied but left for the user to save.
   */
  insertInBoard(board: Board, text: string, plan: (current: string) => number[]): Promise<'unchanged' | 'saved' | 'unsaved'>;
}

export type MediaLibraryPort = MediaPort & ImageFolderPort;

/** How Clean Unused Media names a file in `images/`; a loose file is its bare name. */
const IMAGES_PREFIX = `${IMAGES_DIR}/`;

/**
 * Images in `.lavagna/media/images/` — and, until they are migrated, directly
 * in `.lavagna/media/` — that no board in `.lavagna/` mentions. Those in
 * `images/` come back as `images/<name>`. A board that can't be read or listed
 * fails the whole check — its links are unknown, so no image can be called
 * unused.
 */
export async function findUnusedMediaFiles(
  media: MediaLibraryPort,
  boards: BoardRepositoryPort,
): Promise<string[]> {
  const loose = (await media.listFiles()).filter(isCleanableMediaName);
  const images = (await media.listImageFiles()).filter(isCleanableMediaName);
  if (loose.length === 0 && images.length === 0) {
    return [];
  }
  const texts = await Promise.all((await boards.listAll()).map((board) => boards.readText(board)));
  return [
    ...findUnusedMedia(images, texts).map((name) => IMAGES_PREFIX + name),
    ...findUnusedMedia(loose, texts),
  ];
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
  media: MediaLibraryPort,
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
      if (name.startsWith(IMAGES_PREFIX)) {
        await media.trashImage(name.slice(IMAGES_PREFIX.length));
      } else {
        await media.trash(name);
      }
      result.trashed.push(name);
    } catch (error) {
      result.failed.push({ name, reason: reasonOf(error) });
    }
  }
  return result;
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Images still directly in `.lavagna/media/`, waiting to move into `images/`. */
export async function findLooseImages(media: MediaPort): Promise<string[]> {
  return (await media.listFiles()).filter(isCleanableMediaName);
}

export interface ImageMigration {
  moved: string[];
  /** Left in place because `images/` already holds that name. */
  skipped: string[];
  failed: { name: string; reason: string }[];
  /** Boards whose links now point into `images/`, saved or not. */
  boardsUpdated: string[];
  /** Of those, the ones that had unsaved edits: changed in the editor, not saved. */
  boardsUnsaved: string[];
  boardsFailed: { name: string; reason: string }[];
}

/**
 * Move every loose image into `images/`, then point the boards' links at the
 * ones that actually moved. Nothing is overwritten. The boards are listed
 * first: if that fails nothing moves, since links that can't be found can't be
 * updated.
 */
export async function migrateLooseImages(
  media: MediaLibraryPort,
  boards: BoardRepositoryPort,
): Promise<ImageMigration> {
  const plan = planImageMigration(await media.listFiles(), await media.listImageFiles());
  const all = await boards.listAll();
  const result: ImageMigration = { moved: [], skipped: [...plan.collisions], failed: [], boardsUpdated: [], boardsUnsaved: [], boardsFailed: [] };
  for (const name of plan.move) {
    try {
      if ((await media.moveToImages(name)) === 'moved') {
        result.moved.push(name);
      } else {
        result.skipped.push(name);
      }
    } catch (error) {
      result.failed.push({ name, reason: reasonOf(error) });
    }
  }
  if (result.moved.length === 0) {
    return result;
  }
  for (const board of all) {
    try {
      const outcome = await media.insertInBoard(board, IMAGES_PREFIX, (text) => mediaLinkInsertions(text, result.moved));
      if (outcome !== 'unchanged') {
        result.boardsUpdated.push(board.name);
      }
      if (outcome === 'unsaved') {
        result.boardsUnsaved.push(board.name);
      }
    } catch (error) {
      result.boardsFailed.push({ name: board.name, reason: reasonOf(error) });
    }
  }
  return result;
}
