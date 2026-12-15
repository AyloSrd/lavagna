/**
 * The workspace's Excalidraw scene on disk: `.lavagna/media/excalidraw/`,
 * holding `board.excalidraw` and its images in `files/`. Implementations
 * refuse to read or write through symbolic links or outside the workspace.
 */
export interface ExcalidrawStorePort {
  /** The scene file's text; null when it does not exist. Throws when it is over `maxChars`. */
  readScene(maxChars: number): Promise<string | null>;
  /** Replace the scene file, creating the folders as needed. */
  writeScene(text: string): Promise<void>;
  /** Plain files directly in `files/`; [] when the folder is missing. */
  listFiles(): Promise<string[]>;
  /** A file in `files/`; null when missing or over `maxBytes`. */
  readFile(name: string, maxBytes: number): Promise<Uint8Array | null>;
  /** Create `files/<name>` once; false when it already exists (it is never rewritten). */
  writeFileOnce(name: string, bytes: Uint8Array): Promise<boolean>;
  /** Move `files/<name>` to the trash. */
  trashFile(name: string): Promise<void>;
}
