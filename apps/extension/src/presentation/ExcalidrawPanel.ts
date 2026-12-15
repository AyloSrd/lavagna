import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import { ExcalidrawStorePort } from '../application/ports/ExcalidrawStorePort';
import { MediaPort } from '../application/ports/MediaPort';
import { openScene, saveScene, SceneFile, SceneSession } from '../application/usecases/excalidraw';
import { MAX_FILE_BYTES, relativeLink, sanitizeScene } from '../domain/excalidraw/scene';
import { sniffImageType } from '../domain/media/imageType';
import { log } from '../infrastructure/logging/log';
import { ExcalidrawTheme, ExcalidrawToHost, HostToExcalidraw } from '../shared/messages';
import { decodeFile, describeSaveError, offsetAt, parseExcalidrawMessage } from './excalidrawMessages';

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
  /** The scene on disk as this panel knows it; read-only when it could not be loaded. */
  private _session: SceneSession = { text: null, readOnly: true };
  /** Set once the page has its scene: an image to show can then be sent at once. */
  private _initialized = false;
  /** A board image to show once the page has its scene (`media/images/<name>`). */
  private _pendingImage: string | undefined;

  /**
   * Open the panel, or reveal it. With `imageName` (a board's Excalidraw image
   * link), that PNG is then selected in the scene, and added to it first if it
   * is not there: the drawings already in the scene stay as they are.
   */
  static open(deps: ExcalidrawDeps, imageName?: string): void {
    if (ExcalidrawPanel._current) {
      ExcalidrawPanel._current._panel.reveal(); // where it is: "Beside" would move it to a new group when it is active
    } else {
      ExcalidrawPanel._current = new ExcalidrawPanel(deps);
    }
    if (imageName !== undefined) {
      ExcalidrawPanel._current._requestImage(imageName);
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
        this._enqueue(() => this._handle(msg));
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

  private _enqueue(run: () => Promise<void>): void {
    ExcalidrawPanel._queue = ExcalidrawPanel._queue.then(run).catch((error: unknown) => {
      log(`excalidraw: ${(error as Error).message}`);
      this._toast(`Lavagna: ${(error as Error).message}`);
    });
  }

  private _requestImage(name: string): void {
    this._pendingImage = name;
    if (this._initialized) {
      this._enqueue(() => this._showPendingImage());
    }
  }

  /** Read the board image and hand it to the page, which selects or adds it. */
  private async _showPendingImage(): Promise<void> {
    const name = this._pendingImage;
    this._pendingImage = undefined;
    if (name === undefined) {
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = await this._deps.media.readImage(name, MAX_FILE_BYTES);
    } catch (error) {
      log(`excalidraw: ${name} not shown: ${(error as Error).message}`);
      this._toast(`${name} was not found in .lavagna/media/images`);
      return;
    }
    if (sniffImageType(bytes) !== 'png') {
      this._toast(`${name} is not a PNG`);
      return;
    }
    // The same id for the same bytes, as Excalidraw names its files: the page
    // finds the image again instead of adding a copy on every click.
    const id = crypto.createHash('sha1').update(bytes).digest('hex');
    const dataURL = `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`;
    this._post({ type: 'excalidraw.showImage', image: { id, mimeType: 'image/png', dataURL } });
  }

  private async _handle(msg: ExcalidrawToHost): Promise<void> {
    switch (msg.type) {
      case 'excalidraw.ready': {
        // A refused folder (a symlink, say) still answers: the page opens read-only.
        const opened = await openScene(this._deps.store).catch((error: Error) => ({
          scene: null, files: [], text: null, problem: error.message,
        }));
        this._session = { text: opened.text, readOnly: opened.problem !== undefined };
        this._post({
          type: 'excalidraw.init',
          scene: opened.scene,
          files: opened.files.map((f) => ({
            id: f.id,
            mimeType: f.mimeType,
            dataURL: `data:${f.mimeType};base64,${Buffer.from(f.bytes).toString('base64')}`,
          })),
          theme: themeKind(),
          readOnly: this._session.readOnly,
        });
        this._initialized = true;
        await this._showPendingImage();
        if (opened.problem) {
          void vscode.window.showWarningMessage(
            `Lavagna: the Excalidraw scene was not loaded (${opened.problem}). It opens read-only and the file is left as is.`,
          );
        }
        return;
      }
      case 'excalidraw.save': {
        // Every save is answered, so the page knows which images to send again.
        const decoded = msg.files.map((f) => ({ id: f.id, file: decodeFile(f) }));
        const files = decoded.map((d) => d.file).filter((f): f is SceneFile => f !== null);
        const undecodable = decoded.filter((d) => d.file === null).map((d) => d.id);
        const scene = sanitizeScene(msg.scene);
        if (!scene) {
          this._post({ type: 'excalidraw.saved', refused: msg.files.map((f) => f.id), failed: [], error: 'not a scene' });
          return;
        }
        try {
          const saved = await saveScene(this._deps.store, this._session, scene, files);
          this._session = { ...this._session, text: saved.text };
          const { failure } = saved;
          if (failure) {
            log(`excalidraw: ${failure.name} not written: ${(failure.error as Error)?.message}`);
          }
          const error = failure ? describeSaveError(failure.error, failure.name) : undefined;
          this._post({ type: 'excalidraw.saved', refused: [...undecodable, ...saved.refused], failed: saved.failed, error });
        } catch (error) {
          log(`excalidraw: board.excalidraw not written: ${(error as Error)?.message}`);
          const shown = describeSaveError(error, 'board.excalidraw');
          this._post({ type: 'excalidraw.saved', refused: undecodable, failed: files.map((f) => f.id), error: shown });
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
    // fallback is blocked here). Images arrive as `data:` URLs; `blob:` ones are
    // Excalidraw's resize on insert. No connect-src, so nothing in the page can
    // reach the network.
    const csp = [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      "style-src 'unsafe-inline'",
      'img-src data: blob:',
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
