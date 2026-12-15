import { ExcalidrawStorePort } from '../ports/ExcalidrawStorePort';
import {
  fileNameFor,
  liveFileIds,
  MAX_FILE_BYTES,
  MAX_SCENE_CHARS,
  parseFileName,
  parseSceneText,
  sceneText,
  StoredScene,
  unreferencedFiles,
} from '../../domain/excalidraw/scene';
import { sniffImageType } from '../../domain/media/imageType';

export interface SceneFile {
  id: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface OpenedScene {
  /** Null when there is no scene yet, or it could not be read (see `problem`). */
  scene: StoredScene | null;
  /** The images the live elements use. */
  files: SceneFile[];
  /** The text on disk, so an unchanged save can be skipped. */
  text: string | null;
  /** Set when a scene exists but was not loaded; it must then not be overwritten. */
  problem?: string;
}

/**
 * Read the scene, load the images its live elements use, and move every other
 * image Lavagna stored to the trash. Nothing is swept unless the scene was read.
 */
export async function openScene(store: ExcalidrawStorePort): Promise<OpenedScene> {
  let text: string | null;
  try {
    text = await store.readScene(MAX_SCENE_CHARS);
  } catch (error) {
    return { scene: null, files: [], text: null, problem: (error as Error).message };
  }
  if (text === null) {
    return { scene: null, files: [], text: null };
  }
  const scene = parseSceneText(text);
  if (!scene) {
    return { scene: null, files: [], text: null, problem: 'board.excalidraw is not an Excalidraw scene Lavagna can read' };
  }
  const live = liveFileIds(scene);
  const names = await store.listFiles();
  const files: SceneFile[] = [];
  for (const name of names) {
    const parsed = parseFileName(name);
    const bytes = parsed && live.has(parsed.id) ? await store.readFile(name, MAX_FILE_BYTES) : null;
    if (parsed && bytes) {
      files.push({ ...parsed, bytes });
    }
  }
  for (const name of unreferencedFiles(names, live)) {
    await store.trashFile(name);
  }
  return { scene, files, text };
}

/** Whether `bytes` really are an image of `mimeType`, within the size Excalidraw allows. */
export function isAcceptableImage(bytes: Uint8Array, mimeType: string): boolean {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_FILE_BYTES) {
    return false;
  }
  if (mimeType === 'image/svg+xml') {
    const head = new TextDecoder().decode(bytes.subarray(0, 1024)).replace(/^﻿/, '').trimStart();
    return head.startsWith('<') && /<svg[\s>]/i.test(new TextDecoder().decode(bytes));
  }
  const type = sniffImageType(bytes);
  return type !== null && fileNameFor('x', mimeType) === `x.${type}`;
}

/**
 * Write the images not stored yet, then the scene (unless its text equals
 * `previous`). Returns the scene text now on disk and how many images were refused.
 */
export async function saveScene(
  store: ExcalidrawStorePort,
  scene: StoredScene,
  files: readonly SceneFile[],
  previous: string | null,
): Promise<{ text: string; refused: number }> {
  let refused = 0;
  for (const file of files) {
    const name = fileNameFor(file.id, file.mimeType);
    if (!name || !isAcceptableImage(file.bytes, file.mimeType)) {
      refused++;
      continue;
    }
    await store.writeFileOnce(name, file.bytes);
  }
  const text = sceneText(scene);
  if (text.length > MAX_SCENE_CHARS) {
    throw new Error('the Excalidraw scene is too large to save');
  }
  if (text !== previous) {
    await store.writeScene(text);
  }
  return { text, refused };
}
