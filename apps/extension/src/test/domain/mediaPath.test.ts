// "Clean unused media" moves files to the trash: the folder and each file must
// be shown to be real, inside the workspace, before anything is touched.

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, suite, test } from 'vitest';
import { assertMediaFile, moveIntoImages, realImagesDir, realMediaDir } from '../../infrastructure/paths/mediaPath';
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
  const images = () => path.join(ws, '.lavagna', 'media', 'images');

  test('realImagesDir creates images/ only inside a real media folder', async () => {
    assert.strictEqual(await realImagesDir(ws, { create: true }), null);
    mediaFile('a.png');
    assert.strictEqual(await realImagesDir(ws), null);
    assert.strictEqual(await realImagesDir(ws, { create: true }), images());
    assert.ok(fs.statSync(images()).isDirectory());
  });

  test('a symlinked images folder is refused, and nothing is moved into it', async () => {
    mediaFile('a.png');
    fs.symlinkSync(outside, images());
    await assert.rejects(realImagesDir(ws, { create: true }), ContainmentError);
    await assert.rejects(moveIntoImages('a.png', ws), ContainmentError);
    assert.ok(fs.existsSync(path.join(ws, '.lavagna', 'media', 'a.png')));
    assert.deepStrictEqual(fs.readdirSync(outside), ['photo.png']);
  });

  test('assertMediaFile checks images/ when asked', async () => {
    mediaFile('images/b.png');
    assert.strictEqual(await assertMediaFile('b.png', ws, 'images'), path.join(images(), 'b.png'));
    await assert.rejects(assertMediaFile('b.png', ws), ContainmentError);
  });

  test('moveIntoImages moves a loose image and never overwrites', async () => {
    mediaFile('a.png');
    mediaFile('b.png');
    fs.mkdirSync(images());
    fs.writeFileSync(path.join(images(), 'b.png'), 'kept');
    assert.strictEqual(await moveIntoImages('a.png', ws), 'moved');
    assert.strictEqual(await moveIntoImages('b.png', ws), 'exists');
    assert.ok(!fs.existsSync(path.join(ws, '.lavagna', 'media', 'a.png')));
    assert.strictEqual(fs.readFileSync(path.join(images(), 'a.png'), 'utf8'), 'x');
    assert.strictEqual(fs.readFileSync(path.join(images(), 'b.png'), 'utf8'), 'kept');
    assert.ok(fs.existsSync(path.join(ws, '.lavagna', 'media', 'b.png')));
  });

  test('moveIntoImages refuses links, folders and non-images', async () => {
    mediaFile('notes.md');
    fs.mkdirSync(path.join(ws, '.lavagna', 'media', 'dir.png'));
    fs.symlinkSync(path.join(outside, 'photo.png'), path.join(ws, '.lavagna', 'media', 'link.png'));
    for (const name of ['notes.md', 'dir.png', 'link.png', '.gitkeep', '../a.png']) {
      await assert.rejects(moveIntoImages(name, ws), ContainmentError, name);
    }
  });
});
