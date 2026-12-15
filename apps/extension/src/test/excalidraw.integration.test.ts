import * as assert from 'assert';
import * as vscode from 'vscode';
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
    const hoverText = (line: number): string => {
      const hover = new BlockHoverProvider().provideHover(doc, new vscode.Position(line, 3));
      assert.ok(hover, `no hover on line ${line}`);
      return (hover.contents[0] as vscode.MarkdownString).value;
    };
    assert.ok(hoverText(0).includes('Open Excalidraw](command:lavagna.openExcalidraw)'), hoverText(0));
    assert.ok(!hoverText(0).includes('Canvas'), hoverText(0));
    assert.ok(hoverText(2).includes('Edit Canvas (deprecated) visually'), hoverText(2));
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
});
