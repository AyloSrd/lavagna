import { Board } from '../../domain/boards/board';
import { MediaFolder } from '../../domain/media/mediaLinks';

/** How a loose `.lavagna/media/<name>` compares with `.lavagna/media/images/<name>`. */
export type ImageTwin = 'absent' | 'identical' | 'different';

export interface MediaPort {
  /** False when no workspace folder is open — UI should disable media affordances. */
  readonly isAvailable: boolean;

  /**
   * Persist raw bytes under `.lavagna/media/images/` in the workspace.
   * Returns the workspace-relative path (e.g. `.lavagna/media/images/ab12cd34.png`).
   * Throws `MediaUnavailableError` when `isAvailable` is false.
   */
  save(bytes: Uint8Array, ext: string): Promise<string>;

  /** Plain files (no folders, no links) directly in `.lavagna/media/` or its `images/`; [] when missing. */
  listFiles(folder?: MediaFolder): Promise<string[]>;

  /** Move `<name>` in that folder to the trash. Refuses anything but an image file directly in it. */
  trash(name: string, folder?: MediaFolder): Promise<void>;

  imageTwin(name: string): Promise<ImageTwin>;

  /** The bytes of `images/<name>`, at most `maxBytes`. Refuses links and anything but an image file directly in `images/`. */
  readImage(name: string, maxBytes: number): Promise<Uint8Array>;

  /** Copy loose `<name>` into `images/`, never overwriting. False when `images/` holds other bytes under that name. */
  copyToImages(name: string): Promise<boolean>;

  /** Delete the loose `<name>`. Refuses unless `images/<name>` is an identical copy. */
  removeLoose(name: string): Promise<void>;

  /**
   * Insert `text` at the offsets `plan` gives for the board's current text (an
   * open editor's included), its line breaks in the board's EOL, and save it —
   * unless it is `dirty` with the user's edits.
   */
  insertInBoard(board: Board, text: string, plan: (current: string) => number[]): Promise<{ inserted: number; dirty: boolean }>;
}

export class MediaUnavailableError extends Error {
  constructor() {
    super('No workspace folder is open, so media cannot be saved.');
    this.name = 'MediaUnavailableError';
  }
}
