import * as vscode from 'vscode';
import { parseBlocks } from '../../domain/blocks/parseBlocks';
import { blockLabel, excalidrawImageName, isEditableBlock, isExcalidrawImage } from '../selectors';

/** Command-link hover anywhere inside an editable block — for users who disable CodeLens. */
export class BlockHoverProvider implements vscode.HoverProvider {
  provideHover(doc: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
    const block = parseBlocks(doc.getText()).find(
      (b) =>
        isEditableBlock(b) &&
        position.line >= b.startLine &&
        position.line <= b.endLine,
    );
    if (!block) {
      return undefined;
    }
    const range = new vscode.Range(block.startLine, 0, block.endLine, doc.lineAt(block.endLine).text.length);
    if (isExcalidrawImage(block)) {
      const name = excalidrawImageName(block);
      const query = name ? `?${encodeURIComponent(JSON.stringify([name]))}` : '';
      const open = new vscode.MarkdownString(`[$(edit) Open Excalidraw](command:lavagna.openExcalidraw${query})`, true);
      open.isTrusted = { enabledCommands: ['lavagna.openExcalidraw'] };
      return new vscode.Hover(open, range);
    }
    // Uri travels as a string: command-link arguments are JSON, not live objects.
    const args = encodeURIComponent(
      JSON.stringify([doc.uri.toString(), { kind: block.kind, indexOfKind: block.indexOfKind }]),
    );
    const md = new vscode.MarkdownString(
      `[$(edit) Edit ${blockLabel(block)} visually](command:lavagna.editBlock?${args})`,
      true,
    );
    md.isTrusted = { enabledCommands: ['lavagna.editBlock'] };
    return new vscode.Hover(md, range);
  }
}
