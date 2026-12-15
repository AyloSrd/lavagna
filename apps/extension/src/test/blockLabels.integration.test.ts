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
});
