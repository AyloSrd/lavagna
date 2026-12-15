import * as vscode from 'vscode';
import { parseBlocks } from '../../domain/blocks/parseBlocks';
import { BlockRef } from '../../domain/blocks/types';
import { blockLabel, excalidrawImageName, isEditableBlock, isExcalidrawImage } from '../selectors';

/**
 * "Edit <kind> · Lavagna" above the opening fence of each visually editable
 * block; "Open Excalidraw" above images added from the Excalidraw panel.
 */
export class BlockCodeLensProvider implements vscode.CodeLensProvider {
  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    return parseBlocks(doc.getText())
      .filter(isEditableBlock)
      .map((b) => {
        const ref: BlockRef = { kind: b.kind, indexOfKind: b.indexOfKind };
        const range = new vscode.Range(b.startLine, 0, b.startLine, 0);
        if (isExcalidrawImage(b)) {
          const name = excalidrawImageName(b);
          return new vscode.CodeLens(range, {
            title: 'Open Excalidraw · Lavagna',
            command: 'lavagna.openExcalidraw',
            arguments: name ? [name] : [],
          });
        }
        return new vscode.CodeLens(range, {
          title: `Edit ${blockLabel(b)} · Lavagna`,
          command: 'lavagna.editBlock',
          arguments: [doc.uri, ref],
        });
      });
  }
}
