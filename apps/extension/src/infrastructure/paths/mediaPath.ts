import * as fs from 'fs/promises';
import * as path from 'path';
import { IMAGES_DIR, MediaFolder } from '../../domain/media/mediaLinks';
import { isCleanableMediaName } from '../../domain/media/unusedMedia';
import { assertRealPathInside, ContainmentError } from './realPath';
import { inspectWriteTarget } from './writeTarget';

// The one place that decides whether a file may be moved to the trash by
// "Clean unused media". Node only — no `vscode` import — so the unit tests run
// it against real temp folders and symlinks.
//
// The folder is part of the checkout: a repository can commit
// `.lavagna/media -> ~/Pictures`, or `media/a.png -> ~/.ssh/id_rsa`. Listing
// through the first would offer the user's own photos for deletion; trashing
// the second removes only the link, but nothing here should touch either.

export const MEDIA_DIR = ['.lavagna', 'media'];

/** Where new images go: `.lavagna/media/images/`. */
export const IMAGES_PATH = [...MEDIA_DIR, IMAGES_DIR];

const segmentsOf = (folder: MediaFolder): string[] => (folder === 'images' ? IMAGES_PATH : MEDIA_DIR);

/**
 * The absolute path of `.lavagna/media/` under `workspaceRoot`, or null when it
 * does not exist. Throws a ContainmentError when it — or `.lavagna` — is a
 * symbolic link or not a real folder.
 */
export function realMediaDir(workspaceRoot: string): Promise<string | null> {
  return realFolder(workspaceRoot, 'loose');
}

/** Like realMediaDir, for `.lavagna/media/` or its `images/`. */
export async function realFolder(workspaceRoot: string, folder: MediaFolder): Promise<string | null> {
  const root = path.resolve(workspaceRoot);
  const dir = path.join(root, ...segmentsOf(folder));
  await assertRealPathInside(dir, root, { allowSymlinks: false });
  let stat;
  try {
    stat = await fs.lstat(dir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null;
    }
    throw error;
  }
  if (!stat.isDirectory()) {
    throw new ContainmentError(`${dir} is not a folder`);
  }
  return dir;
}

/**
 * Throws a ContainmentError unless `name` is an image the cleanup may remove or
 * the migration may move: a single file name (no separators, not a dotfile), a
 * regular file — not a link — directly inside a real `.lavagna/media/` (or its
 * real `images/`, for `folder` 'images'). Resolves with its absolute path.
 */
export async function assertMediaFile(name: unknown, workspaceRoot: string, folder: MediaFolder = 'loose'): Promise<string> {
  const label = segmentsOf(folder).join('/');
  if (typeof name !== 'string' || !isCleanableMediaName(name) || name === '..') {
    throw new ContainmentError(`${String(name)} is not an image name in ${label}`);
  }
  const dir = await realFolder(workspaceRoot, folder);
  if (!dir) {
    throw new ContainmentError(`${label} does not exist`);
  }
  const target = path.join(dir, name);
  if (path.dirname(target) !== dir) {
    throw new ContainmentError(`${target} is not directly inside ${dir}`);
  }
  await assertRealPathInside(target, path.resolve(workspaceRoot), { allowSymlinks: false });
  let stat;
  try {
    stat = await fs.lstat(target);
  } catch {
    throw new ContainmentError(`${target} does not exist`);
  }
  if (!stat.isFile()) {
    throw new ContainmentError(`${target} is not a regular file`);
  }
  return target;
}

/**
 * Compare the loose image `<name>` with `images/<name>`, byte for byte. Both
 * pass the cleanup's checks: regular image files in real folders, no links.
 */
export async function imageTwin(name: string, workspaceRoot: string): Promise<{ source: string; target: string; twin: 'absent' | 'identical' | 'different' }> {
  const source = await assertMediaFile(name, workspaceRoot);
  const target = path.join(path.dirname(source), IMAGES_DIR, name);
  if ((await inspectWriteTarget(target, path.resolve(workspaceRoot))).kind === 'absent') {
    return { source, target, twin: 'absent' };
  }
  const [a, b] = await Promise.all([fs.readFile(source), fs.readFile(target)]);
  return { source, target, twin: a.equals(b) ? 'identical' : 'different' };
}

/**
 * Copy the loose image `<name>` into `images/` (created if missing), never
 * overwriting: the target is opened exclusively, and removed again if this
 * call created it and the copy then failed or does not read back identical.
 * True when `images/<name>` holds the same bytes; false when it holds others.
 */
export async function copyIntoImages(name: string, workspaceRoot: string): Promise<boolean> {
  const { source, target, twin } = await imageTwin(name, workspaceRoot);
  if (twin !== 'absent') {
    return twin === 'identical';
  }
  await fs.mkdir(path.dirname(target)).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
  });
  if (!(await realFolder(workspaceRoot, 'images'))) {
    throw new ContainmentError(`${path.dirname(target)} is not a folder`);
  }
  let created = false;
  try {
    const handle = await fs.open(target, 'wx');
    created = true;
    try {
      await handle.writeFile(await fs.readFile(source));
    } finally {
      await handle.close();
    }
    if ((await imageTwin(name, workspaceRoot)).twin !== 'identical') {
      throw new Error(`${target} did not read back identical`);
    }
    return true;
  } catch (error) {
    if (created) {
      await fs.unlink(target).catch(() => undefined);
    } else if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return (await imageTwin(name, workspaceRoot)).twin === 'identical';
    }
    throw error;
  }
}

/** Delete the loose image `<name>` — only when `images/<name>` is an identical copy. */
export async function removeLooseTwin(name: string, workspaceRoot: string): Promise<void> {
  const { source, twin } = await imageTwin(name, workspaceRoot);
  if (twin !== 'identical') {
    throw new ContainmentError(`${name} has no identical copy in images/`);
  }
  await fs.unlink(source);
}
