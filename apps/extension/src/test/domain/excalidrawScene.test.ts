import * as assert from 'assert';
import { suite, test } from 'vitest';
import { ExcalidrawStorePort } from '../../application/ports/ExcalidrawStorePort';
import { isAcceptableImage, openScene, saveScene } from '../../application/usecases/excalidraw';
import {
  fileNameFor,
  isFileId,
  liveFileIds,
  MAX_SCENE_CHARS,
  parseFileName,
  parseSceneText,
  relativeLink,
  sanitizeScene,
  sceneText,
  unreferencedFiles,
} from '../../domain/excalidraw/scene';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const ID = 'e8c20b9e64882cac3107c2069ceba7d08a151051';
const image = (fileId: string, isDeleted = false) => ({ type: 'image', id: `img-${fileId}`, fileId, isDeleted });

/** An in-memory store; `trashed` records what the sweep removed. */
function memoryStore(scene: string | null, files: Record<string, Uint8Array> = {}) {
  const trashed: string[] = [];
  const written: string[] = [];
  const store: ExcalidrawStorePort = {
    readScene: async () => scene,
    writeScene: async (text) => { scene = text; },
    listFiles: async () => Object.keys(files),
    readFile: async (name) => files[name] ?? null,
    writeFileOnce: async (name, bytes) => {
      if (files[name]) { return false; }
      files[name] = bytes;
      written.push(name);
      return true;
    },
    trashFile: async (name) => { trashed.push(name); delete files[name]; },
  };
  return { store, trashed, written, scene: () => scene };
}

suite('sanitizeScene', () => {
  test('a crafted scene (GHSA-v2vq-3h6w-9r3c) loses its iframe, embeddable and customData', () => {
    const crafted = {
      type: 'excalidraw',
      elements: [
        { type: 'iframe', id: 'a', customData: { generationData: { status: 'done', html: '<script>alert(1)</script>' } } },
        { type: 'embeddable', id: 'b', link: 'https://example.com' },
        { type: 'rectangle', id: 'c', customData: { generationData: { html: '<script>' } } },
        { type: 'text', id: 'd', text: 'hi' },
        'not an element',
        { id: 'no type' },
      ],
      appState: { viewBackgroundColor: '#fff', gridSize: 20, openDialog: { name: 'ttd' }, scrollX: 10, scrollY: 5, zoom: { value: 2 } },
    };
    const scene = sanitizeScene(crafted);
    assert.deepStrictEqual(scene, {
      elements: [{ type: 'rectangle', id: 'c' }, { type: 'text', id: 'd', text: 'hi' }],
      appState: { viewBackgroundColor: '#fff', gridSize: 20 },
    });
    assert.ok(!sceneText(scene!).includes('script'));
  });

  test('anything without an elements array is not a scene', () => {
    assert.strictEqual(sanitizeScene(null), null);
    assert.strictEqual(sanitizeScene({ elements: {} }), null);
    assert.strictEqual(parseSceneText('{not json'), null);
    assert.strictEqual(parseSceneText(' '.repeat(MAX_SCENE_CHARS + 1)), null);
  });

  test('what is written reads back the same, with no image data inside', () => {
    const scene = { elements: [{ type: 'rectangle', id: 'r' }], appState: { gridSize: 20 } };
    const text = sceneText(scene);
    assert.deepStrictEqual(JSON.parse(text).files, {});
    assert.deepStrictEqual(parseSceneText(text), scene);
  });
});

suite('scene files', () => {
  test('ids and names are validated, both ways', () => {
    assert.ok(isFileId(ID));
    for (const bad of ['', '../x', 'a/b', 'a.b', 'x'.repeat(65), 42]) {
      assert.ok(!isFileId(bad), String(bad));
    }
    assert.strictEqual(fileNameFor(ID, 'image/jpeg'), `${ID}.jpg`);
    assert.strictEqual(fileNameFor(ID, 'text/html'), null);
    assert.strictEqual(fileNameFor('../x', 'image/png'), null);
    assert.deepStrictEqual(parseFileName(`${ID}.svg`), { id: ID, mimeType: 'image/svg+xml' });
    for (const bad of ['.png', `${ID}.exe`, `${ID}`, 'a b.png', '..png']) {
      assert.strictEqual(parseFileName(bad), null, bad);
    }
  });

  test('only live image elements keep their file; unknown names are never swept', () => {
    const scene = { elements: [image('keep'), image('gone', true), { type: 'rectangle', id: 'r', fileId: 'x' }], appState: {} };
    const live = liveFileIds(scene);
    assert.deepStrictEqual([...live], ['keep']);
    assert.deepStrictEqual(unreferencedFiles(['keep.png', 'gone.png', 'x.png', 'notes.txt', '.DS_Store'], live), ['gone.png', 'x.png']);
  });

  test('an image must be what its type says, under 4 MB', () => {
    assert.ok(isAcceptableImage(PNG, 'image/png'));
    assert.ok(!isAcceptableImage(PNG, 'image/jpeg'));
    assert.ok(!isAcceptableImage(new TextEncoder().encode('<html>'), 'image/png'));
    assert.ok(isAcceptableImage(new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="x"></svg>'), 'image/svg+xml'));
    assert.ok(!isAcceptableImage(new TextEncoder().encode('hello <svg>'), 'image/svg+xml'));
    assert.ok(!isAcceptableImage(new Uint8Array(4 * 1024 * 1024 + 1), 'image/png'));
  });
});

suite('openScene / saveScene', () => {
  test('open loads live images and trashes the rest', async () => {
    const text = sceneText({ elements: [image(ID)], appState: {} });
    const m = memoryStore(text, { [`${ID}.png`]: PNG, 'stale.png': PNG, 'readme.txt': PNG });
    const opened = await openScene(m.store);
    assert.deepStrictEqual(opened.files.map((f) => f.id), [ID]);
    assert.deepStrictEqual(m.trashed, ['stale.png']);
    assert.strictEqual(opened.text, text);
  });

  test('nothing is swept when the scene is missing or unreadable', async () => {
    for (const scene of [null, '{"elements": 3}']) {
      const m = memoryStore(scene, { 'stale.png': PNG });
      const opened = await openScene(m.store);
      assert.deepStrictEqual(m.trashed, []);
      assert.strictEqual(opened.problem !== undefined, scene !== null);
    }
  });

  test('save writes new images once, refuses bad ones, and skips an unchanged scene', async () => {
    const m = memoryStore(null);
    const scene = { elements: [image(ID)], appState: {} };
    const file = { id: ID, mimeType: 'image/png', bytes: PNG };
    const first = await saveScene(m.store, { text: null, readOnly: false }, scene, [file, { ...file, id: 'bad', bytes: new Uint8Array([1]) }]);
    assert.deepStrictEqual([first.refused, first.failed], [['bad'], []]);
    assert.deepStrictEqual(m.written, [`${ID}.png`]);
    m.store.writeScene = async () => assert.fail('an unchanged scene was rewritten');
    await saveScene(m.store, { text: first.text, readOnly: false }, scene, [file]);
    assert.deepStrictEqual(m.written, [`${ID}.png`]);
  });

  test('a failed image write is reported for a retry; the scene is still written', async () => {
    const m = memoryStore(null);
    m.store.writeFileOnce = async () => { throw Object.assign(new Error('ENOSPC: no space left, open /home/me/x'), { code: 'ENOSPC' }); };
    const scene = { elements: [image(ID)], appState: {} };
    const saved = await saveScene(m.store, { text: null, readOnly: false }, scene, [{ id: ID, mimeType: 'image/png', bytes: PNG }]);
    assert.deepStrictEqual([saved.failed, saved.refused, saved.failure?.name], [[ID], [], `${ID}.png`]);
    assert.strictEqual(m.scene(), saved.text);
  });

  test('a read-only session writes nothing', async () => {
    const m = memoryStore('kept as is');
    const fail = async () => assert.fail('a read-only scene was written');
    Object.assign(m.store, { writeScene: fail, writeFileOnce: fail, trashFile: fail });
    const saved = await saveScene(m.store, { text: null, readOnly: true }, { elements: [], appState: {} }, [{ id: ID, mimeType: 'image/png', bytes: PNG }]);
    assert.deepStrictEqual(saved, { text: null, refused: [], failed: [ID] });
    assert.strictEqual(m.scene(), 'kept as is');
  });
});

suite('relativeLink', () => {
  test('from a board to a file, both workspace-relative', () => {
    assert.strictEqual(relativeLink('.lavagna/plan.lavagna.md', '.lavagna/media/images/a.png'), 'media/images/a.png');
    assert.strictEqual(relativeLink('notes/x.lavagna.md', '.lavagna/media/images/a.png'), '../.lavagna/media/images/a.png');
    assert.strictEqual(relativeLink('top.lavagna.md', '.lavagna/media/images/a.png'), '.lavagna/media/images/a.png');
    assert.strictEqual(relativeLink('my notes (1)/x.lavagna.md', 'my notes (1)/b c.png'), 'b%20c.png');
    assert.strictEqual(relativeLink('a/b/x.lavagna.md', 'a/c/d.png'), '../c/d.png');
  });

  test('characters that would break or redirect the link are percent-encoded', () => {
    assert.strictEqual(
      relativeLink('x.lavagna.md', 'a #1?/[b] (c) 50%/d#e?f[g]h (i) 9%.png'),
      'a%20%231%3F/%5Bb%5D%20%28c%29%2050%25/d%23e%3Ff%5Bg%5Dh%20%28i%29%209%25.png',
    );
    assert.strictEqual(relativeLink('q?/[b]/x.lavagna.md', 'q?/m/a.png'), '../m/a.png');
  });
});
