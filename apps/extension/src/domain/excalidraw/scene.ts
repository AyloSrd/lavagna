// The workspace's one Excalidraw scene, as stored on disk. Pure — no vscode,
// no fs, no browser.
//
// `.lavagna/media/excalidraw/board.excalidraw` holds elements + appState only;
// each image's bytes live once in `files/<fileId>.<ext>`. The scene file is
// part of the checkout, so it is untrusted: Excalidraw's own `restore()` keeps
// an `iframe` element's `customData.generationData.html` and renders it as a
// scripted `srcdoc` (GHSA-v2vq-3h6w-9r3c, no upstream fix). Everything goes
// through `sanitizeScene` before it reaches the webview or the disk.

/** Scene path segments under the workspace root, and where its images go. */
export const EXCALIDRAW_DIR = ['.lavagna', 'media', 'excalidraw'];
export const SCENE_FILE = 'board.excalidraw';
export const FILES_DIR = 'files';

/** Largest scene accepted (no base64 inside, so this is generous). */
export const MAX_SCENE_CHARS = 10_000_000;
export const MAX_ELEMENTS = 100_000;
/** Excalidraw refuses images over 4 MB after its own downscale; so does the host. */
export const MAX_FILE_BYTES = 4 * 1024 * 1024;

/** Element types never restored: they render third-party or stored HTML in an iframe. */
const DROPPED_TYPES = new Set(['iframe', 'embeddable']);
/**
 * The appState kept on disk: the look of the board, not the session. Scroll
 * and zoom stay out, so panning does not rewrite the file (or the git diff).
 */
const KEPT_APP_STATE: Record<string, 'string' | 'number' | 'boolean'> = {
  viewBackgroundColor: 'string',
  gridSize: 'number',
  gridStep: 'number',
  gridModeEnabled: 'boolean',
};

/** Image formats a scene file may hold, by MIME type. */
export const FILE_EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
};

export interface StoredScene {
  elements: Record<string, unknown>[];
  appState: Record<string, unknown>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Excalidraw file ids: a SHA-1 hex digest, or a 40-char nanoid when hashing failed. */
export function isFileId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
}

/**
 * The scene with what must not be restored taken out: iframe/embeddable
 * elements, every element's `customData`, and appState beyond KEPT_APP_STATE.
 * Null when it does not have the shape of a scene at all.
 */
export function sanitizeScene(raw: unknown): StoredScene | null {
  if (!isObj(raw) || !Array.isArray(raw.elements) || raw.elements.length > MAX_ELEMENTS) {
    return null;
  }
  const elements: Obj[] = [];
  for (const el of raw.elements) {
    if (!isObj(el) || typeof el.type !== 'string' || typeof el.id !== 'string' || DROPPED_TYPES.has(el.type)) {
      continue;
    }
    const { customData: _dropped, ...rest } = el;
    elements.push(rest);
  }
  const appState: Obj = {};
  const source = isObj(raw.appState) ? raw.appState : {};
  for (const [key, type] of Object.entries(KEPT_APP_STATE)) {
    if (typeof source[key] === type && (type !== 'number' || Number.isFinite(source[key]))) {
      appState[key] = source[key];
    }
  }
  return { elements, appState };
}

/** Parse the scene file's text. Null when it is too large, not JSON, or not a scene. */
export function parseSceneText(text: string): StoredScene | null {
  if (text.length > MAX_SCENE_CHARS) {
    return null;
  }
  try {
    return sanitizeScene(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The file written to disk: Excalidraw's own format, with no image data inside. */
export function sceneText(scene: StoredScene): string {
  return JSON.stringify({ type: 'excalidraw', version: 2, source: 'lavagna', ...scene, files: {} }, null, 2);
}

/** The file ids the scene's live (not deleted) image elements use. */
export function liveFileIds(scene: StoredScene): Set<string> {
  const ids = new Set<string>();
  for (const el of scene.elements) {
    if (el.type === 'image' && el.isDeleted !== true && isFileId(el.fileId)) {
      ids.add(el.fileId);
    }
  }
  return ids;
}

/** `<id>.<ext>` for an image of that MIME type; null for an unknown type or a bad id. */
export function fileNameFor(id: string, mimeType: string): string | null {
  const ext = FILE_EXT_BY_MIME[mimeType];
  return ext && isFileId(id) ? `${id}.${ext}` : null;
}

/** The id and MIME type a stored file name stands for; null for anything else. */
export function parseFileName(name: string): { id: string; mimeType: string } | null {
  const dot = name.lastIndexOf('.');
  const id = name.slice(0, dot);
  const mimeType = Object.keys(FILE_EXT_BY_MIME).find((mime) => FILE_EXT_BY_MIME[mime] === name.slice(dot + 1));
  return dot > 0 && mimeType && isFileId(id) ? { id, mimeType } : null;
}

/** Stored files no live element uses — Lavagna's own names only; anything else is left alone. */
export function unreferencedFiles(names: readonly string[], live: ReadonlySet<string>): string[] {
  return names.filter((name) => {
    const parsed = parseFileName(name);
    return parsed !== null && !live.has(parsed.id);
  });
}

/** Characters a link target cannot hold as is: they end `(…)`, start a fragment or query, or read as escapes. */
const LINK_ESCAPES: Record<string, string> = {
  '%': '%25', ' ': '%20', '(': '%28', ')': '%29', '#': '%23', '?': '%3F', '[': '%5B', ']': '%5D',
};

/**
 * The markdown link target from a board to a file, both workspace-relative
 * with `/`: `notes/a.lavagna.md` → `.lavagna/media/images/x.png` gives
 * `../.lavagna/media/images/x.png`, with LINK_ESCAPES percent-encoded.
 */
export function relativeLink(boardPath: string, targetPath: string): string {
  const from = boardPath.split('/').slice(0, -1);
  const to = targetPath.split('/');
  let common = 0;
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) {
    common++;
  }
  return [...from.slice(common).map(() => '..'), ...to.slice(common)]
    .join('/')
    .replace(/[% ()#?[\]]/g, (c) => LINK_ESCAPES[c]);
}
