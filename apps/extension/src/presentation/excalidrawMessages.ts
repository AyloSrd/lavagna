import { SceneFile } from '../application/usecases/excalidraw';
import { isFileId, MAX_FILE_BYTES } from '../domain/excalidraw/scene';
import { ExcalidrawFileData, ExcalidrawToHost } from '../shared/messages';
import { MAX_IMAGE_BASE64_CHARS } from './webviewMessages';

// Validation of what the Excalidraw page posts, and the small text helpers
// the panel uses. Pure — no `vscode` — so the unit tests can reach them.

const MAX_DATA_URL_CHARS = Math.ceil(MAX_FILE_BYTES / 3) * 4 + 64;
const MAX_FILES_PER_SAVE = 1_000;

/**
 * A save problem as the page shows it: the error code and the file name, never
 * a path (system errors carry the absolute one; the log gets the full error).
 */
export function describeSaveError(error: unknown, name: string): string {
  const code = (error as { code?: unknown } | null)?.code;
  return `${typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code) ? code : 'write failed'}: ${name}`;
}

/** The offset of `line`:`character` in `text`, clamped to the line's end (the board may have changed). */
export function offsetAt(text: string, line: number, character: number): number {
  let start = 0;
  for (let i = 0; i < line; i++) {
    const next = text.indexOf('\n', start);
    if (next < 0) {
      return text.length;
    }
    start = next + 1;
  }
  const newline = text.indexOf('\n', start);
  // A CRLF line ends before its `\r`.
  const end = newline < 0 ? text.length : newline > start && text[newline - 1] === '\r' ? newline - 1 : newline;
  return Math.min(start + character, end);
}

/** An image the page sent, as bytes; null when its data URL is not of the declared type. */
export function decodeFile(file: ExcalidrawFileData): SceneFile | null {
  const prefix = `data:${file.mimeType};base64,`;
  if (!file.dataURL.startsWith(prefix)) {
    return null;
  }
  return { id: file.id, mimeType: file.mimeType, bytes: new Uint8Array(Buffer.from(file.dataURL.slice(prefix.length), 'base64')) };
}

/** Narrow an untrusted message from the page; scene contents are checked by `sanitizeScene`. */
export function parseExcalidrawMessage(raw: unknown): ExcalidrawToHost | null {
  const o = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  if (o.type === 'excalidraw.ready') {
    return { type: 'excalidraw.ready' };
  }
  if (o.type === 'excalidraw.addPng') {
    const data = o.dataBase64;
    return typeof data === 'string' && data.length > 0 && data.length <= MAX_IMAGE_BASE64_CHARS
      ? { type: 'excalidraw.addPng', dataBase64: data }
      : null;
  }
  const scene = o.scene as Record<string, unknown> | null | undefined;
  if (o.type !== 'excalidraw.save' || typeof scene !== 'object' || scene === null || !Array.isArray(scene.elements) || !Array.isArray(o.files)) {
    return null;
  }
  const files = (o.files as unknown[]).slice(0, MAX_FILES_PER_SAVE).filter((f): f is ExcalidrawFileData => {
    const x = (typeof f === 'object' && f !== null ? f : {}) as Record<string, unknown>;
    return isFileId(x.id) && typeof x.mimeType === 'string' && x.mimeType.length <= 64 &&
      typeof x.dataURL === 'string' && x.dataURL.length <= MAX_DATA_URL_CHARS;
  });
  const appState = typeof scene.appState === 'object' && scene.appState !== null ? scene.appState : {};
  return { type: 'excalidraw.save', scene: { elements: scene.elements, appState: appState as Record<string, unknown> }, files };
}
