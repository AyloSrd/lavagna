// "Clean unused media" moves files to the trash: the folder and each file must
// be shown to be real, inside the workspace, before anything is touched.

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, suite, test } from 'vitest';
import { assertMediaFile, copyIntoImages, realMediaDir, removeLooseTwin } from '../../infrastructure/paths/mediaPath';
import { ContainmentError } from '../../infrastructure/paths/realPath';

let base: string;
let ws: string;
let outside: string;

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lavagna-mediapath-')));
  ws = path.join(base, 'ws');
  outside = path.join(base, 'outside');
  fs.mkdirSync(path.join(ws, '.lavagna'), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'photo.png'), 'x');
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

function mediaFile(name: string): string {
  const file = path.join(ws, '.lavagna', 'media', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x');
  return file;
}

suite('realMediaDir', () => {
  test('null when .lavagna/media does not exist', async () => {
    assert.strictEqual(await realMediaDir(ws), null);
  });

  test('the folder when it is real', async () => {
    mediaFile('a.png');
    assert.strictEqual(await realMediaDir(ws), path.join(ws, '.lavagna', 'media'));
  });

  test('a symlinked media folder is refused', async () => {
    fs.symlinkSync(outside, path.join(ws, '.lavagna', 'media'));
    await assert.rejects(realMediaDir(ws), ContainmentError);
  });

  test('a symlinked .lavagna is refused', async () => {
    fs.rmSync(path.join(ws, '.lavagna'), { recursive: true });
    fs.mkdirSync(path.join(outside, 'media'));
    fs.symlinkSync(outside, path.join(ws, '.lavagna'));
    await assert.rejects(realMediaDir(ws), ContainmentError);
  });

  test('a file named media is refused', async () => {
    fs.writeFileSync(path.join(ws, '.lavagna', 'media'), 'x');
    await assert.rejects(realMediaDir(ws), ContainmentError);
  });
});

suite('assertMediaFile', () => {
  test('an image directly in .lavagna/media is accepted', async () => {
    const file = mediaFile('a.png');
    assert.strictEqual(await assertMediaFile('a.png', ws), file);
  });

  test('names that are not a single image file name are refused', async () => {
    mediaFile('a.png');
    for (const name of [undefined, 42, '', '..', '../a.png', 'sub/a.png', '.gitkeep', 'notes.md', '\0.png']) {
      await assert.rejects(assertMediaFile(name, ws), ContainmentError, JSON.stringify(name));
    }
  });

  test('a symlink in the media folder is refused, even to an image', async () => {
    mediaFile('a.png');
    fs.symlinkSync(path.join(outside, 'photo.png'), path.join(ws, '.lavagna', 'media', 'link.png'));
    await assert.rejects(assertMediaFile('link.png', ws), ContainmentError);
  });

  test('a folder named like an image is refused', async () => {
    fs.mkdirSync(path.join(ws, '.lavagna', 'media', 'dir.png'), { recursive: true });
    await assert.rejects(assertMediaFile('dir.png', ws), ContainmentError);
  });

  test('a missing file is refused', async () => {
    mediaFile('a.png');
    await assert.rejects(assertMediaFile('b.png', ws), ContainmentError);
  });
});

suite('images/', () => {
  const images = (name = '') => path.join(ws, '.lavagna', 'media', 'images', name);
  const loose = (name: string) => path.join(ws, '.lavagna', 'media', name);

  test('copyIntoImages creates images/, copies, and keeps the original until removeLooseTwin', async () => {
    mediaFile('a.png');
    assert.strictEqual(await copyIntoImages('a.png', ws), true);
    assert.strictEqual(fs.readFileSync(images('a.png'), 'utf8'), 'x');
    assert.ok(fs.existsSync(loose('a.png')));
    assert.strictEqual(await assertMediaFile('a.png', ws, 'images'), images('a.png'));
    await removeLooseTwin('a.png', ws);
    assert.ok(!fs.existsSync(loose('a.png')));
  });

  test('an identical twin counts as copied; a different one is never overwritten or removed', async () => {
    mediaFile('same.png');
    mediaFile('other.png');
    fs.mkdirSync(images());
    fs.writeFileSync(images('same.png'), 'x');
    fs.writeFileSync(images('other.png'), 'kept');
    assert.strictEqual(await copyIntoImages('same.png', ws), true);
    assert.strictEqual(await copyIntoImages('other.png', ws), false);
    assert.strictEqual(fs.readFileSync(images('other.png'), 'utf8'), 'kept');
    await assert.rejects(removeLooseTwin('other.png', ws), ContainmentError);
    assert.ok(fs.existsSync(loose('other.png')));
  });

  test('a copy that fails or reads back wrong after creating the target removes it, and images/ if it made it', async () => {
    mediaFile('a.png');
    const faults = [
      async (h: fs.promises.FileHandle) => { await h.writeFile('x'); throw new Error('disk full'); },
      (h: fs.promises.FileHandle) => h.writeFile('y').then(() => undefined),
    ];
    for (const fault of faults) {
      await assert.rejects(copyIntoImages('a.png', ws, fault));
      assert.ok(!fs.existsSync(images()));
      assert.ok(fs.existsSync(loose('a.png')));
    }
  });

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a copy refused by the folder leaves no target and the original in place', async () => {
    mediaFile('a.png');
    fs.mkdirSync(images());
    fs.chmodSync(images(), 0o555);
    try {
      await assert.rejects(copyIntoImages('a.png', ws));
    } finally {
      fs.chmodSync(images(), 0o755);
    }
    assert.deepStrictEqual(fs.readdirSync(images()), []);
    assert.ok(fs.existsSync(loose('a.png')));
  });

  test('a symlinked images folder is refused, and nothing is copied into it', async () => {
    mediaFile('a.png');
    fs.symlinkSync(outside, images());
    await assert.rejects(copyIntoImages('a.png', ws), ContainmentError);
    assert.deepStrictEqual(fs.readdirSync(outside), ['photo.png']);
  });

  test('links, folders and non-images are refused', async () => {
    mediaFile('notes.md');
    fs.mkdirSync(loose('dir.png'));
    fs.symlinkSync(path.join(outside, 'photo.png'), loose('link.png'));
    for (const name of ['notes.md', 'dir.png', 'link.png', '.gitkeep', '../a.png']) {
      await assert.rejects(copyIntoImages(name, ws), ContainmentError, name);
    }
  });
});
