import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { ImageTwin, MediaPort } from '../../application/ports/MediaPort';
import { Board } from '../../domain/boards/board';
import { MediaFolder } from '../../domain/media/mediaLinks';
import { log } from '../logging/log';
import { assertMediaFile, copyIntoImages, IMAGES_PATH, imageTwin, realFolder, removeLooseTwin } from '../paths/mediaPath';
import { assertRealPathInside, ContainmentError } from '../paths/realPath';
import { createFileExclusive, inspectWriteTarget, WriteTarget } from '../paths/writeTarget';

/**
 * Writes media files into `.lavagna/media/images/` within the workspace, and
 * moves the ones saved loose in `.lavagna/media/` before that folder existed.
 *
 * The folder is part of the checkout, so a repository can plant anything in it
 * — and the file name is the hash of the bytes, which anyone can compute for
 * the bundled blank page. A committed `.lavagna/media/<hash>.png` (or
 * `.lavagna`, or `media`) that is a symlink to `.git/config` or `~/.bashrc`
 * would turn a click on "Blank page" into an overwrite of that file. So on a
 * local workspace nothing is written until the whole path down from the
 * workspace root is shown to be real folders and the file is either absent or
 * already a regular file.
 */
export class VsCodeMediaRepository implements MediaPort {
  readonly isAvailable = true;

  constructor(private readonly _workspaceRoot: vscode.Uri) {}

  async save(bytes: Uint8Array, ext: string): Promise<string> {
    // Defence in depth: `ext` is interpolated into the filename and joinPath
    // normalizes `..`, so an unvalidated value could escape the media folder.
    if (!/^[a-z0-9]{1,8}$/i.test(ext)) {
      throw new Error('Refusing to write media with a suspicious extension.');
    }
    const dir = vscode.Uri.joinPath(this._workspaceRoot, ...IMAGES_PATH);
    // Content-hashed name dedupes identical images and avoids collisions.
    const hash = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    const name = `${hash}.${ext}`;
    const target = vscode.Uri.joinPath(dir, name);
    const relative = [...IMAGES_PATH, name].join('/');

    try {
      if (this._workspaceRoot.scheme === 'file') {
        await this._saveLocal(dir, target, bytes, relative);
      } else {
        await this._saveVirtual(dir, target, bytes, relative);
      }
    } catch (error) {
      if (error instanceof ContainmentError) {
        log(`media: ${error.message}`);
        throw new Error(
          `Lavagna: refusing to write ${relative} — .lavagna/media and its images folder must be real folders inside the workspace, with no symbolic links, and the image path must be free or a plain file.`,
        );
      }
      throw error;
    }
    return relative;
  }

  async listFiles(folder: MediaFolder = 'loose'): Promise<string[]> {
    const dir = await this._guard(() => realFolder(this._localRoot(), folder));
    if (!dir) {
      return [];
    }
    const entries = await vscode.workspace.fs.readDirectory(vscode.Uri.file(dir));
    // Exactly `File`: a symlink to a file reports `File | SymbolicLink`.
    return entries.filter(([, type]) => type === vscode.FileType.File).map(([name]) => name);
  }

  async trash(name: string, folder: MediaFolder = 'loose'): Promise<void> {
    const target = await this._guard(() => assertMediaFile(name, this._localRoot(), folder));
    await vscode.workspace.fs.delete(vscode.Uri.file(target), { useTrash: true });
  }

  async imageTwin(name: string): Promise<ImageTwin> {
    return (await this._guard(() => imageTwin(name, this._localRoot()))).twin;
  }

  async readImage(name: string, maxBytes: number): Promise<Uint8Array> {
    const target = await this._guard(() => assertMediaFile(name, this._localRoot(), 'images'));
    const { size } = await vscode.workspace.fs.stat(vscode.Uri.file(target));
    if (size > maxBytes) {
      throw new Error(`${name} is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
    }
    return vscode.workspace.fs.readFile(vscode.Uri.file(target));
  }

  async copyToImages(name: string): Promise<boolean> {
    return this._guard(() => copyIntoImages(name, this._localRoot()));
  }

  async removeLoose(name: string): Promise<void> {
    await this._guard(() => removeLooseTwin(name, this._localRoot()));
  }

  /**
   * Through the editor, not the disk: a WorkspaceEdit keeps an open editor and
   * its undo stack in step, where a raw write would clash with unsaved edits.
   * A board with unsaved edits is left for the user to save.
   */
  async insertInBoard(
    board: Board,
    text: string,
    plan: (current: string) => number[],
  ): Promise<{ inserted: number; dirty: boolean }> {
    // As for images, nothing is written through a link. (listAll refused non-files.)
    try {
      await assertRealPathInside(board.fsPath, this._localRoot(), { allowSymlinks: false });
    } catch (error) {
      if (error instanceof ContainmentError) {
        log(`media: ${error.message}`);
        throw new Error('it is a symbolic link or not inside the workspace, so it was not edited');
      }
      throw error;
    }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(board.fsPath));
    const offsets = plan(doc.getText());
    // Dirty even with nothing to insert: the file on disk may still hold old links.
    const dirty = doc.isDirty;
    // Line breaks follow the board: a CRLF board gets `\r\n`.
    const lines = doc.eol === vscode.EndOfLine.CRLF ? text.replace(/\r?\n/g, '\r\n') : text;
    const edit = new vscode.WorkspaceEdit();
    for (const offset of offsets) {
      edit.insert(doc.uri, doc.positionAt(offset), lines);
    }
    if (offsets.length > 0 && !(await vscode.workspace.applyEdit(edit))) {
      throw new Error('the editor refused the edit');
    }
    if (offsets.length > 0 && !dirty && !(await doc.save())) {
      throw new Error('the board could not be saved');
    }
    return { inserted: offsets.length, dirty };
  }

  /**
   * Cleaning reads and deletes on the local disk only, where the symlink checks
   * mean something; a virtual workspace may not even have a trash.
   */
  private _localRoot(): string {
    if (this._workspaceRoot.scheme !== 'file') {
      throw new Error('Lavagna: unused media can only be cleaned in a local folder.');
    }
    return this._workspaceRoot.fsPath;
  }

  private async _guard<T>(check: () => Promise<T>): Promise<T> {
    try {
      return await check();
    } catch (error) {
      if (error instanceof ContainmentError) {
        log(`media: ${error.message}`);
        throw new Error(
          'Lavagna: refusing to touch media — .lavagna/media and its images folder must be real folders inside the workspace, with no symbolic links, and only image files directly in them are moved or removed.',
        );
      }
      throw error;
    }
  }

  /** A folder on the local disk, where git can have committed symlinks. */
  private async _saveLocal(
    dir: vscode.Uri,
    target: vscode.Uri,
    bytes: Uint8Array,
    relative: string,
  ): Promise<void> {
    const root = this._workspaceRoot.fsPath;
    // Before `mkdir`, which would happily create through a link…
    await inspectWriteTarget(target.fsPath, root);
    await vscode.workspace.fs.createDirectory(dir);
    // …and after, to see what is really there now.
    const existing = await inspectWriteTarget(target.fsPath, root);
    if (this._sameOrRefuse(existing, bytes, relative)) {
      return;
    }
    // `wx` (O_EXCL) refuses a symlink or a file that appeared since the check.
    if (await createFileExclusive(target.fsPath, bytes)) {
      return;
    }
    const raced = await inspectWriteTarget(target.fsPath, root);
    if (raced.kind === 'absent' || !this._sameOrRefuse(raced, bytes, relative)) {
      throw new Error(`Lavagna: could not create ${relative} — try again.`);
    }
  }

  /**
   * A virtual workspace (`vscode-vfs://…`). Its `fsPath` names nothing on the
   * local disk, so the Node checks don't apply — and the providers behind such
   * schemes (GitHub, remote repositories) have no symlinks to follow. Kept to
   * what `workspace.fs` can say: an existing entry must be a plain file.
   */
  private async _saveVirtual(
    dir: vscode.Uri,
    target: vscode.Uri,
    bytes: Uint8Array,
    relative: string,
  ): Promise<void> {
    await vscode.workspace.fs.createDirectory(dir);
    let existing: WriteTarget = { kind: 'absent' };
    try {
      const stat = await vscode.workspace.fs.stat(target);
      if (stat.type !== vscode.FileType.File) {
        throw new ContainmentError(`${target.toString()} exists and is not a regular file`);
      }
      existing = { kind: 'file', size: stat.size };
    } catch (error) {
      if (error instanceof ContainmentError) {
        throw error;
      }
      // Not there (or not statable): fall through to the write.
    }
    if (this._sameOrRefuse(existing, bytes, relative)) {
      return;
    }
    await vscode.workspace.fs.writeFile(target, bytes);
  }

  /**
   * True when `relative` already holds these bytes, so there is nothing to
   * write. Same name means same content hash: identical bytes are there, and
   * nothing is overwritten. A regular file of another size under that name is
   * not ours; leave it and say so. False when the name is free.
   */
  private _sameOrRefuse(existing: WriteTarget, bytes: Uint8Array, relative: string): boolean {
    if (existing.kind !== 'file') {
      return false;
    }
    if (existing.size === bytes.byteLength) {
      return true;
    }
    throw new Error(
      `Lavagna: ${relative} already exists with different content — move or delete it, then try again.`,
    );
  }
}
