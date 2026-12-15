import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import { ExcalidrawStorePort } from '../application/ports/ExcalidrawStorePort';
import { MediaPort } from '../application/ports/MediaPort';
import { openScene, saveScene, SceneFile } from '../application/usecases/excalidraw';
import { isFileId, MAX_FILE_BYTES, relativeLink, sanitizeScene } from '../domain/excalidraw/scene';
import { sniffImageType } from '../domain/media/imageType';
import { log } from '../infrastructure/logging/log';
import { ExcalidrawFileData, ExcalidrawTheme, ExcalidrawToHost, HostToExcalidraw } from '../shared/messages';
import { MAX_IMAGE_BASE64_CHARS } from './webviewMessages';

export interface ExcalidrawDeps {
  extensionUri: vscode.Uri;
  workspaceRoot: vscode.Uri;
  store: ExcalidrawStorePort;
  media: MediaPort;
}

/** Where "Add to lavagna as png" inserts: the last cursor in a board. */
interface BoardCursor {
  fsPath: string;
  line: number;
  character: number;
}

const MAX_DATA_URL_CHARS = Math.ceil(MAX_FILE_BYTES / 3) * 4 + 64;
const MAX_FILES_PER_SAVE = 1_000;

/**
 * Singleton panel hosting the workspace's one Excalidraw scene, same pattern
 * as BlockEditorPanel. The page autosaves through the host; images live
 * beside the scene, written once each.
 */
export class ExcalidrawPanel {
  static readonly viewType = 'lavagna.excalidraw';
  private static _current: ExcalidrawPanel | undefined;
  private static _cursor: BoardCursor | undefined;
  /**
   * Every store operation, in order, across panels: a save still running when
   * the panel closes finishes before a reopened panel reads the scene.
   */
  private static _queue: Promise<void> = Promise.resolve();

  private readonly _panel: vscode.WebviewPanel;
  private readonly _disposables: vscode.Disposable[] = [];
  private _disposed = false;
  /** The scene text on disk, so an unchanged save is skipped. */
  private _lastText: string | null = null;
  /** Set when the scene on disk could not be loaded: it is then never overwritten. */
  private _readOnly = false;

  static open(deps: ExcalidrawDeps): void {
    if (ExcalidrawPanel._current) {
      ExcalidrawPanel._current._panel.reveal(vscode.ViewColumn.Beside);
    } else {
      ExcalidrawPanel._current = new ExcalidrawPanel(deps);
    }
  }

  /** Remember the cursor of the board the user was last in. */
  static trackBoardCursor(): vscode.Disposable {
    const note = (editor: vscode.TextEditor | undefined): void => {
      const doc = editor?.document;
      if (editor && doc && doc.uri.scheme === 'file' && doc.fileName.endsWith('.lavagna.md')) {
        const { line, character } = editor.selection.active;
        ExcalidrawPanel._cursor = { fsPath: doc.uri.fsPath, line, character };
      }
    };
    note(vscode.window.activeTextEditor);
    return vscode.Disposable.from(
      vscode.window.onDidChangeTextEditorSelection((e) => note(e.textEditor)),
      vscode.window.onDidChangeActiveTextEditor(note),
    );
  }

  private constructor(private readonly _deps: ExcalidrawDeps) {
    this._panel = vscode.window.createWebviewPanel(ExcalidrawPanel.viewType, 'Excalidraw', vscode.ViewColumn.Beside, {
      enableScripts: true,
      retainContextWhenHidden: true,
      // Only the extension's own media: images reach the page as data: URLs.
      localResourceRoots: [vscode.Uri.joinPath(_deps.extensionUri, 'media')],
    });
    this._panel.webview.html = this._html();
    this._panel.webview.onDidReceiveMessage(
      (raw: unknown) => {
        const msg = parseExcalidrawMessage(raw);
        if (!msg) {
          log('excalidraw: webview message ignored');
          return;
        }
        // Serialized, so two saves never write at once.
        ExcalidrawPanel._queue = ExcalidrawPanel._queue.then(() => this._handle(msg)).catch((error: unknown) => {
          log(`excalidraw: ${(error as Error).message}`);
          this._toast(`Lavagna: ${(error as Error).message}`);
        });
      },
      undefined,
      this._disposables,
    );
    this._disposables.push(
      vscode.window.onDidChangeActiveColorTheme(() => this._post({ type: 'excalidraw.theme', theme: themeKind() })),
      // The page also flushes on its own `visibilitychange`/`pagehide`.
      this._panel.onDidChangeViewState(() => {
        if (!this._panel.visible) {
          this._post({ type: 'excalidraw.flush' });
        }
      }),
    );
    this._panel.onDidDispose(() => {
      this._disposed = true;
      ExcalidrawPanel._current = undefined;
      vscode.Disposable.from(...this._disposables).dispose();
    });
  }

  private async _handle(msg: ExcalidrawToHost): Promise<void> {
    switch (msg.type) {
      case 'excalidraw.ready': {
        // A refused folder (a symlink, say) still answers: the page opens read-only.
        const opened = await openScene(this._deps.store).catch((error: Error) => ({
          scene: null, files: [], text: null, problem: error.message,
        }));
        this._lastText = opened.text;
        this._readOnly = opened.problem !== undefined;
        this._post({
          type: 'excalidraw.init',
          scene: opened.scene,
          files: opened.files.map((f) => ({
            id: f.id,
            mimeType: f.mimeType,
            dataURL: `data:${f.mimeType};base64,${Buffer.from(f.bytes).toString('base64')}`,
          })),
          theme: themeKind(),
          readOnly: this._readOnly,
        });
        if (opened.problem) {
          void vscode.window.showWarningMessage(
            `Lavagna: the Excalidraw scene was not loaded (${opened.problem}). It opens read-only and the file is left as is.`,
          );
        }
        return;
      }
      case 'excalidraw.save': {
        const scene = sanitizeScene(msg.scene);
        if (this._readOnly || !scene) {
          return;
        }
        const files = msg.files.map(decodeFile).filter((f): f is SceneFile => f !== null);
        const saved = await saveScene(this._deps.store, scene, files, this._lastText);
        this._lastText = saved.text;
        const refused = saved.refused + msg.files.length - files.length;
        if (refused > 0) {
          this._toast(`${refused} image(s) not saved: not a PNG, JPEG, GIF, WebP, BMP or SVG under 4 MB`);
        }
        return;
      }
      case 'excalidraw.addPng':
        return this._addPng(Buffer.from(msg.dataBase64, 'base64'));
    }
  }

  /** Save the PNG under media/images/ and link it at the last board cursor. */
  private async _addPng(bytes: Uint8Array): Promise<void> {
    const cursor = ExcalidrawPanel._cursor;
    const root = this._deps.workspaceRoot.fsPath;
    const boardRel = cursor ? path.relative(root, cursor.fsPath).split(path.sep).join('/') : '';
    if (!cursor || !boardRel || boardRel.startsWith('../') || path.isAbsolute(boardRel)) {
      this._toast('Click into a board first: the image goes where its cursor is');
      return;
    }
    if (sniffImageType(bytes) !== 'png') {
      throw new Error('the exported image is not a PNG');
    }
    const fromRoot = await this._deps.media.save(bytes, 'png');
    // On its own line: an image line is a block of its own in a board.
    const text = `${cursor.character > 0 ? '\n' : ''}![excalidraw](${relativeLink(boardRel, fromRoot)})\n`;
    const board = { name: path.basename(cursor.fsPath), slug: '', fsPath: cursor.fsPath };
    await this._deps.media.insertInBoard(board, text, (current) => [offsetAt(current, cursor.line, cursor.character)]);
    // The next image goes after this one, not before it.
    ExcalidrawPanel._cursor = { fsPath: cursor.fsPath, line: cursor.line + (cursor.character > 0 ? 2 : 1), character: 0 };
    this._toast('Added to board');
  }

  private _toast(message: string): void {
    this._post({ type: 'excalidraw.toast', message });
  }

  private _post(msg: HostToExcalidraw): void {
    // A save queued before close still runs; its toast has nowhere to go.
    if (!this._disposed) {
      void this._panel.webview.postMessage(msg);
    }
  }

  private _html(): string {
    const webview = this._panel.webview;
    const media = vscode.Uri.joinPath(this._deps.extensionUri, 'media');
    const script = webview.asWebviewUri(vscode.Uri.joinPath(media, 'excalidraw.js'));
    const assets = `${webview.asWebviewUri(vscode.Uri.joinPath(media, 'excalidraw-assets')).toString()}/`;
    const nonce = crypto.randomBytes(16).toString('base64');
    // As strict as the block editor's. Fonts are self-hosted (Excalidraw's CDN
    // fallback is blocked here); `blob:` images are Excalidraw's resize on
    // insert. No connect-src, so nothing in the page can reach the network.
    const csp = [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      "style-src 'unsafe-inline'",
      `img-src ${webview.cspSource} data: blob:`,
      `font-src ${webview.cspSource}`,
      "form-action 'none'",
      "base-uri 'none'",
    ].join('; ');
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${csp};" />
  <title>Excalidraw</title>
  <style>* { box-sizing: border-box; margin: 0; padding: 0; } body { height: 100vh; }</style>
</head>
<body>
  <div id="root" data-asset-path="${assets}"></div>
  <script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}

function themeKind(): ExcalidrawTheme {
  const kind = vscode.window.activeColorTheme.kind;
  return kind === vscode.ColorThemeKind.Dark || kind === vscode.ColorThemeKind.HighContrast ? 'dark' : 'light';
}

/** The offset of `line`:`character` in `text`, clamped to the line's end (the board may have changed). */
function offsetAt(text: string, line: number, character: number): number {
  let start = 0;
  for (let i = 0; i < line; i++) {
    const next = text.indexOf('\n', start);
    if (next < 0) {
      return text.length;
    }
    start = next + 1;
  }
  const end = text.indexOf('\n', start);
  return Math.min(start + character, end < 0 ? text.length : end);
}

/** An image the page sent, as bytes; null when its data URL is not of the declared type. */
function decodeFile(file: ExcalidrawFileData): SceneFile | null {
  const prefix = `data:${file.mimeType};base64,`;
  if (!file.dataURL.startsWith(prefix)) {
    return null;
  }
  return { id: file.id, mimeType: file.mimeType, bytes: new Uint8Array(Buffer.from(file.dataURL.slice(prefix.length), 'base64')) };
}

/** Narrow an untrusted message from the page; scene contents are checked by `sanitizeScene`. */
export function parseExcalidrawMessage(raw: unknown): ExcalidrawToHost | null {
  const o = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  if (o.type === 'excalidraw.ready') {
    return { type: 'excalidraw.ready' };
  }
  if (o.type === 'excalidraw.addPng') {
    const data = o.dataBase64;
    return typeof data === 'string' && data.length > 0 && data.length <= MAX_IMAGE_BASE64_CHARS
      ? { type: 'excalidraw.addPng', dataBase64: data }
      : null;
  }
  const scene = o.scene as Record<string, unknown> | null | undefined;
  if (o.type !== 'excalidraw.save' || typeof scene !== 'object' || scene === null || !Array.isArray(scene.elements) || !Array.isArray(o.files)) {
    return null;
  }
  const files = (o.files as unknown[]).slice(0, MAX_FILES_PER_SAVE).filter((f): f is ExcalidrawFileData => {
    const x = (typeof f === 'object' && f !== null ? f : {}) as Record<string, unknown>;
    return isFileId(x.id) && typeof x.mimeType === 'string' && x.mimeType.length <= 64 &&
      typeof x.dataURL === 'string' && x.dataURL.length <= MAX_DATA_URL_CHARS;
  });
  const appState = typeof scene.appState === 'object' && scene.appState !== null ? scene.appState : {};
  return { type: 'excalidraw.save', scene: { elements: scene.elements, appState: appState as Record<string, unknown> }, files };
}
