import * as assert from 'assert';
import { suite, test } from 'vitest';
import { decodeFile, describeSaveError, offsetAt, parseExcalidrawMessage } from '../../presentation/excalidrawMessages';
import { MAX_IMAGE_BASE64_CHARS } from '../../presentation/webviewMessages';

const ID = 'e8c20b9e64882cac3107c2069ceba7d08a151051';
const file = (over: Record<string, unknown> = {}) => ({ id: ID, mimeType: 'image/png', dataURL: 'data:image/png;base64,iVBORw0KGgo=', ...over });
const save = (over: Record<string, unknown> = {}) => ({ type: 'excalidraw.save', scene: { elements: [], appState: {} }, files: [], ...over });

suite('parseExcalidrawMessage', () => {
  test('well-formed messages pass', () => {
    assert.deepStrictEqual(parseExcalidrawMessage({ type: 'excalidraw.ready', extra: 1 }), { type: 'excalidraw.ready' });
    assert.deepStrictEqual(parseExcalidrawMessage({ type: 'excalidraw.addPng', dataBase64: 'AAAA' }), { type: 'excalidraw.addPng', dataBase64: 'AAAA' });
    assert.deepStrictEqual(parseExcalidrawMessage(save({ files: [file()] })), save({ files: [file()] }));
  });

  test('unknown types and wrong shapes are dropped', () => {
    for (const raw of [
      null, 'excalidraw.ready', 42, [], {}, { type: 'excalidraw.init' }, { type: 'excalidraw.saved' },
      { type: 'excalidraw.addPng' }, { type: 'excalidraw.addPng', dataBase64: '' }, { type: 'excalidraw.addPng', dataBase64: 7 },
      save({ scene: null }), save({ scene: { elements: 'x' } }), save({ scene: { elements: {} } }), save({ files: 'x' }),
    ]) {
      assert.strictEqual(parseExcalidrawMessage(raw), null, JSON.stringify(raw));
    }
  });

  test('a missing or odd appState becomes empty, never a non-object', () => {
    const parsed = parseExcalidrawMessage(save({ scene: { elements: [], appState: 'x' } }));
    assert.deepStrictEqual(parsed, save());
  });

  test('oversize payloads are refused', () => {
    assert.strictEqual(parseExcalidrawMessage({ type: 'excalidraw.addPng', dataBase64: 'A'.repeat(MAX_IMAGE_BASE64_CHARS + 1) }), null);
    const big = file({ dataURL: `data:image/png;base64,${'A'.repeat(Math.ceil((4 * 1024 * 1024) / 3) * 4 + 64)}` });
    const parsed = parseExcalidrawMessage(save({ files: [big, file({ mimeType: 'x'.repeat(65) })] }));
    assert.deepStrictEqual(parsed, save());
    const many = parseExcalidrawMessage(save({ files: Array.from({ length: 1_200 }, () => file()) }));
    assert.strictEqual(many?.type === 'excalidraw.save' && many.files.length, 1_000);
  });

  test('files with bad ids or fields are dropped, the rest kept', () => {
    const bad = ['../x', 'a/b', 'a.png', '', 'x'.repeat(65), 7].map((id) => file({ id }));
    const parsed = parseExcalidrawMessage(save({ files: [...bad, file({ dataURL: 3 }), 'nope', null, file()] }));
    assert.deepStrictEqual(parsed, save({ files: [file()] }));
  });
});

suite('decodeFile', () => {
  test('the data URL must be of the declared type', () => {
    assert.deepStrictEqual(decodeFile(file({ dataURL: 'data:image/png;base64,AQID' }))?.bytes, new Uint8Array([1, 2, 3]));
    assert.strictEqual(decodeFile(file({ mimeType: 'image/svg+xml' })), null);
    assert.strictEqual(decodeFile(file({ dataURL: 'data:image/png,AQID' })), null);
  });
});

suite('describeSaveError', () => {
  test('the code and the file name, never the path in the message', () => {
    const eacces = Object.assign(new Error("EACCES: permission denied, open '/Users/me/ws/.lavagna/media/excalidraw/files/a.png'"), { code: 'EACCES' });
    assert.strictEqual(describeSaveError(eacces, 'a.png'), 'EACCES: a.png');
    assert.strictEqual(describeSaveError(new Error('/Users/me/secret went wrong'), 'board.excalidraw'), 'write failed: board.excalidraw');
    assert.strictEqual(describeSaveError({ code: '/etc/passwd' }, 'a.png'), 'write failed: a.png');
    assert.strictEqual(describeSaveError(null, 'a.png'), 'write failed: a.png');
  });
});

suite('offsetAt', () => {
  test('clamps to the line, before a CRLF line break', () => {
    assert.strictEqual(offsetAt('ab\ncd\n', 1, 1), 4);
    assert.strictEqual(offsetAt('ab\ncd\n', 1, 99), 5);
    assert.strictEqual(offsetAt('ab\r\ncd\r\nef', 1, 99), 6);
    assert.strictEqual(offsetAt('ab\r\n\r\nef', 1, 0), 4);
    assert.strictEqual(offsetAt('ab', 5, 0), 2);
  });
});
