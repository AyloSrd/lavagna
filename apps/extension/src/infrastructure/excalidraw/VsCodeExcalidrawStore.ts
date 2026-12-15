import * as fs from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import { ExcalidrawStorePort } from '../../application/ports/ExcalidrawStorePort';
import { EXCALIDRAW_DIR, FILES_DIR, parseFileName, SCENE_FILE } from '../../domain/excalidraw/scene';
import { log } from '../logging/log';
import { assertRealPathInside, ContainmentError } from '../paths/realPath';
import { createFileExclusive, inspectWriteTarget } from '../paths/writeTarget';

/**
 * `.lavagna/media/excalidraw/` on the local disk. Like the media folder it is
 * part of the checkout, so a repository can commit any of it as a symbolic
 * link (`files/<id>.png -> ~/.ssh/id_rsa`, `excalidraw -> ~`): every read,
 * write and trash first proves the whole path down from the workspace root is
 * real folders and, where something exists, a regular file.
 */
export class VsCodeExcalidrawStore implements ExcalidrawStorePort {
  private readonly _dir: string;
  private readonly _files: string;

  constructor(private readonly _root: string) {
    this._dir = path.join(_root, ...EXCALIDRAW_DIR);
    this._files = path.join(this._dir, FILES_DIR);
  }

  readScene(maxChars: number): Promise<string | null> {
    return this._guard(async () => {
      const target = await inspectWriteTarget(path.join(this._dir, SCENE_FILE), this._root);
      if (target.kind === 'absent') {
        return null;
      }
      const text = target.size <= maxChars * 4 ? await fs.readFile(path.join(this._dir, SCENE_FILE), 'utf8') : null;
      if (text === null || text.length > maxChars) {
        throw new Error(`board.excalidraw is larger than ${maxChars} characters`);
      }
      return text;
    });
  }

  writeScene(text: string): Promise<void> {
    return this._guard(async () => {
      const target = path.join(this._dir, SCENE_FILE);
      await inspectWriteTarget(target, this._root); // before mkdir, which follows links…
      await fs.mkdir(this._dir, { recursive: true });
      await inspectWriteTarget(target, this._root); // …and after, to see what is there now
      await fs.writeFile(target, text, 'utf8');
    });
  }

  listFiles(): Promise<string[]> {
    return this._guard(async () => {
      await assertRealPathInside(this._files, this._root, { allowSymlinks: false });
      try {
        const entries = await fs.readdir(this._files, { withFileTypes: true });
        return entries.filter((e) => e.isFile()).map((e) => e.name);
      } catch (error) {
        if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          return [];
        }
        throw error;
      }
    });
  }

  readFile(name: string, maxBytes: number): Promise<Uint8Array | null> {
    return this._guard(async () => {
      const file = this._filepath(name);
      const target = await inspectWriteTarget(file, this._root);
      return target.kind === 'file' && target.size <= maxBytes ? new Uint8Array(await fs.readFile(file)) : null;
    });
  }

  writeFileOnce(name: string, bytes: Uint8Array): Promise<boolean> {
    return this._guard(async () => {
      const file = this._filepath(name);
      await inspectWriteTarget(file, this._root);
      await fs.mkdir(this._files, { recursive: true });
      if ((await inspectWriteTarget(file, this._root)).kind === 'file') {
        return false; // ids are content hashes: same name, same image
      }
      return createFileExclusive(file, bytes);
    });
  }

  trashFile(name: string): Promise<void> {
    return this._guard(async () => {
      const file = this._filepath(name);
      if ((await inspectWriteTarget(file, this._root)).kind === 'file') {
        await vscode.workspace.fs.delete(vscode.Uri.file(file), { useTrash: true });
      }
    });
  }

  /** `files/<name>`, for a name of Lavagna's own (`<fileId>.<ext>`) only. */
  private _filepath(name: string): string {
    if (!parseFileName(name)) {
      throw new ContainmentError(`${name} is not an Excalidraw file name`);
    }
    return path.join(this._files, name);
  }

  private async _guard<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ContainmentError) {
        log(`excalidraw: ${error.message}`);
        throw new Error(
          'refusing to touch .lavagna/media/excalidraw — it must be real folders inside the workspace, with no symbolic links',
        );
      }
      throw error;
    }
  }
}
