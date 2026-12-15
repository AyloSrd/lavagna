import * as assert from 'assert';
import * as vscode from 'vscode';
import { BlockCodeLensProvider } from '../presentation/providers/BlockCodeLensProvider';
import { BlockHoverProvider } from '../presentation/providers/BlockHoverProvider';

async function markdown(content: string): Promise<vscode.TextDocument> {
  return vscode.workspace.openTextDocument({ language: 'markdown', content });
}

suite('block labels', () => {
  test('the CodeLens above a canvas image says it is deprecated', async () => {
    const doc = await markdown('# Board\n\n![canvas](media/sketch.png)\n');
    const lenses = new BlockCodeLensProvider().provideCodeLenses(doc);
    assert.deepStrictEqual(
      lenses.map((l) => l.command?.title),
      ['Edit Canvas (deprecated) · Lavagna'],
    );
    assert.strictEqual(lenses[0].range.start.line, 2);
  });

  test('the hover over a canvas image uses the same label', async () => {
    const doc = await markdown('![canvas](media/sketch.png)\n');
    const hover = new BlockHoverProvider().provideHover(doc, new vscode.Position(0, 3));
    assert.ok(hover, 'no hover offered');
    const text = (hover.contents[0] as vscode.MarkdownString).value;
    assert.ok(text.includes('Edit Canvas (deprecated) visually'), text);
  });

  test('other blocks keep their labels', async () => {
    const doc = await markdown('```tree\nroot\n```\n');
    const lenses = new BlockCodeLensProvider().provideCodeLenses(doc);
    assert.deepStrictEqual(lenses.map((l) => l.command?.title), ['Edit tree · Lavagna']);
  });

  test('mermaid blocks are named by their header: ER, sequence, flowchart', async () => {
    const doc = await markdown(
      '```mermaid\n%% entities\nerDiagram\n  A ||--o{ B : has\n```\n\n' +
      '```mermaid\nsequenceDiagram\n  A->>B: hi\n```\n\n' +
      '```mermaid\nflowchart TD\n  a --> b\n```\n',
    );
    const lenses = new BlockCodeLensProvider().provideCodeLenses(doc);
    assert.deepStrictEqual(lenses.map((l) => l.command?.title), [
      'Edit ER diagram · Lavagna',
      'Edit sequence diagram · Lavagna',
      'Edit flowchart · Lavagna',
    ]);
    const hover = (line: number) =>
      (new BlockHoverProvider().provideHover(doc, new vscode.Position(line, 1))!.contents[0] as vscode.MarkdownString).value;
    assert.ok(hover(2).includes('Edit ER diagram visually'), hover(2));
    assert.ok(hover(7).includes('Edit sequence diagram visually'), hover(7));
    assert.ok(hover(12).includes('Edit flowchart visually'), hover(12));
  });

  test('the editor tab is named the same way', async () => {
    const doc = await markdown('```mermaid\nerDiagram\n  A ||--o{ B : has\n```\n');
    await vscode.commands.executeCommand('lavagna.editBlock', doc.uri, { kind: 'mermaid', indexOfKind: 0 });
    const tab = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs)
      .find((t) => t.input instanceof vscode.TabInputWebview && t.input.viewType.includes('lavagna.blockEditor'));
    // The panel opens as "Lavagna" and is renamed once the block is read, so
    // wait for the rename itself, not just for the tab.
    for (let i = 0; i < 50 && !tab()?.label.startsWith('ER diagram #1'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(tab()?.label.startsWith('ER diagram #1'), tab()?.label);
    await vscode.window.tabGroups.close(tab()!);
  });
});
