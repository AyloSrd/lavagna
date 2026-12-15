import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { VsCodeExcalidrawStore } from '../infrastructure/excalidraw/VsCodeExcalidrawStore';
import { VsCodeMediaRepository } from '../infrastructure/media/VsCodeMediaRepository';
import { offsetAt } from '../presentation/excalidrawMessages';
import { BlockCodeLensProvider } from '../presentation/providers/BlockCodeLensProvider';
import { BlockHoverProvider } from '../presentation/providers/BlockHoverProvider';

function excalidrawTabs(): vscode.Tab[] {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.includes('lavagna.excalidraw'));
}

suite('excalidraw', () => {
  test('the CodeLens and hover over an Excalidraw image open the panel; a canvas keeps its label', async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: 'markdown',
      content: '![excalidraw](media/images/a.png)\n\n![canvas](media/b.png)\n',
    });
    const lenses = new BlockCodeLensProvider().provideCodeLenses(doc);
    assert.deepStrictEqual(
      lenses.map((l) => [l.command?.title, l.command?.command]),
      [
        ['Open Excalidraw · Lavagna', 'lavagna.openExcalidraw'],
        ['Edit Canvas (deprecated) · Lavagna', 'lavagna.editBlock'],
      ],
    );
    // The image link carries its file name, so the panel can show that image.
    assert.deepStrictEqual(lenses[0].command?.arguments, ['a.png']);
    const hoverText = (line: number): string => {
      const hover = new BlockHoverProvider().provideHover(doc, new vscode.Position(line, 3));
      assert.ok(hover, `no hover on line ${line}`);
      return (hover.contents[0] as vscode.MarkdownString).value;
    };
    assert.ok(hoverText(0).includes(`Open Excalidraw](command:lavagna.openExcalidraw?${encodeURIComponent('["a.png"]')})`), hoverText(0));
    assert.ok(!hoverText(0).includes('Canvas'), hoverText(0));
    assert.ok(hoverText(2).includes('Edit Canvas (deprecated) visually'), hoverText(2));
  });

  test('only a PNG directly in media/images is passed on', async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: 'markdown',
      content: '![excalidraw](media/images/a.png)\n\n![excalidraw](../media/images/b-1.png)\n\n![excalidraw](media/c.png)\n\n![excalidraw](media/images/d.svg)\n',
    });
    const args = new BlockCodeLensProvider().provideCodeLenses(doc).map((l) => l.command?.arguments);
    assert.deepStrictEqual(args, [['a.png'], ['b-1.png'], [], []]);
  });

  test('the command opens one panel, and reveals it when run again', async () => {
    await vscode.commands.executeCommand('lavagna.openExcalidraw');
    await vscode.commands.executeCommand('lavagna.openExcalidraw');
    for (let i = 0; i < 50 && excalidrawTabs().length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.strictEqual(excalidrawTabs().length, 1);
    await vscode.window.tabGroups.close(excalidrawTabs());
  });

  test('the store refuses symbolic links, folder or file, and writes nothing through them', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lavagna-excalidraw-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'lavagna-outside-'));
    const name = 'e8c20b9e64882cac3107c2069ceba7d08a151051.png';
    const dir = path.join(root, '.lavagna', 'media', 'excalidraw');
    try {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      fs.symlinkSync(outside, dir, 'dir');
      const store = new VsCodeExcalidrawStore(root);
      for (const run of [() => store.readScene(1_000), () => store.writeScene('{}'), () => store.listFiles(), () => store.writeFileOnce(name, new Uint8Array([1]))]) {
        await assert.rejects(run(), /refusing to touch/);
      }
      assert.deepStrictEqual(fs.readdirSync(outside), []);

      fs.unlinkSync(dir);
      fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
      const secret = path.join(outside, 'secret');
      fs.writeFileSync(secret, 'secret');
      fs.symlinkSync(secret, path.join(dir, 'files', name));
      for (const run of [() => store.readFile(name, 1_000), () => store.writeFileOnce(name, new Uint8Array([1])), () => store.trashFile(name), () => store.readFile('../x.png', 1_000)]) {
        await assert.rejects(run(), /refusing to touch/);
      }
      assert.strictEqual(fs.readFileSync(secret, 'utf8'), 'secret');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test('a link added to a CRLF board uses CRLF line breaks', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lavagna-crlf-'));
    try {
      const fsPath = path.join(root, 'plan.lavagna.md');
      fs.writeFileSync(fsPath, '# Plan\r\nIntro\r\n\r\nEnd\r\n');
      const media = new VsCodeMediaRepository(vscode.Uri.file(root));
      const board = { name: 'plan.lavagna.md', slug: '', fsPath };
      await media.insertInBoard(board, '\n![excalidraw](media/images/a.png)\n', (current) => [offsetAt(current, 1, 99)]);
      assert.strictEqual(fs.readFileSync(fsPath, 'utf8'), '# Plan\r\nIntro\r\n![excalidraw](media/images/a.png)\r\n\r\n\r\nEnd\r\n');
    } finally {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
