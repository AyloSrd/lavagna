import * as path from 'path';
import * as vscode from 'vscode';
import {
  artifactBoardPath,
  artifactNameOf,
  artifactPrompt,
} from '../../domain/artifacts/artifactPrompt';
import { log } from '../../infrastructure/logging/log';
import { assertBoardFile, BoardMissingError } from '../../infrastructure/paths/boardPath';

// "Copy Prompt to Publish as GitHub Artifact": copies a prompt that asks the
// user's coding agent to publish a board as a GitHub pull request artifact.
// The extension itself runs no git or gh and makes no network call; it only
// validates the board and writes text to the clipboard.

const SAVE_AND_COPY = 'Save and Copy';

/**
 * The dialogs the command shows, and the two side effects it has (saving the
 * board, writing the clipboard). Injectable so the integration test can answer
 * the dialogs and make either side effect fail.
 */
export interface ArtifactPromptUi {
  showWarningMessage(
    message: string,
    options: vscode.MessageOptions,
    ...items: string[]
  ): Thenable<string | undefined>;
  showErrorMessage(message: string): Thenable<unknown>;
  showInformationMessage(message: string): Thenable<unknown>;
  saveDocument(document: vscode.TextDocument): Thenable<boolean>;
  writeClipboard(text: string): Thenable<void>;
}

export const windowUi: ArtifactPromptUi = {
  showWarningMessage: (message, options, ...items) =>
    vscode.window.showWarningMessage(message, options, ...items),
  showErrorMessage: (message) => vscode.window.showErrorMessage(message),
  showInformationMessage: (message) => vscode.window.showInformationMessage(message),
  saveDocument: (document) => document.save(),
  writeClipboard: (text) => vscode.env.clipboard.writeText(text),
};

export function registerArtifactCommand(): vscode.Disposable {
  return vscode.commands.registerCommand('lavagna.copyArtifactPrompt', (arg?: unknown) =>
    copyArtifactPrompt(arg, windowUi),
  );
}

/**
 * The file path the command was invoked on, or `undefined` when the argument is
 * not one it accepts. Every argument is untrusted — whatever the caller of the
 * command passed — so this only picks a candidate path; `assertBoardFile`
 * decides whether it is a board.
 *
 * - a `Board` from the Boards tree → its `fsPath`;
 * - a `vscode.Uri` from the editor title menu → only a `file` URI;
 * - nothing (the palette) → the active editor's document, `file` scheme only;
 * - an array (multi-select) → its first element, by the same rules.
 */
function candidatePath(arg: unknown): string | undefined {
  if (arg === undefined) {
    const uri = vscode.window.activeTextEditor?.document.uri;
    return uri?.scheme === 'file' ? uri.fsPath : undefined;
  }
  // An empty array is refused, not read as "no argument".
  const value: unknown = Array.isArray(arg) ? arg[0] : arg;
  if (value instanceof vscode.Uri) {
    return value.scheme === 'file' ? value.fsPath : undefined;
  }
  if (typeof value === 'object' && value !== null && typeof (value as { fsPath?: unknown }).fsPath === 'string') {
    return (value as { fsPath: string }).fsPath;
  }
  return undefined;
}

/** Same file, by path; case-insensitive where the default file system is. */
function samePath(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === 'win32' || process.platform === 'darwin'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

/** An error message with the workspace root cut out, for showing to the user. */
function shortReason(error: unknown, root: string): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split(root + path.sep).join('').split(root).join('the workspace folder');
}

/**
 * Validates the board `arg` points at, offers to save it if it has unsaved
 * changes, and copies the filled prompt to the clipboard. Resolves `true` when
 * the prompt was copied. Never throws for a bad argument: it refuses with a
 * message instead.
 */
export async function copyArtifactPrompt(arg: unknown, ui: ArtifactPromptUi = windowUi): Promise<boolean> {
  const fail = (logged: string, shown: string) => {
    log(`copyArtifactPrompt: ${logged}`);
    void ui.showErrorMessage(`Lavagna: ${shown}`);
    return false;
  };
  const refuse = (reason: string) =>
    fail(
      `refused — ${reason}`,
      `this works on a board file directly inside .lavagna/ of the first workspace folder, the one Lavagna uses (${reason}).`,
    );

  const root = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!root || root.scheme !== 'file') {
    return refuse('no local folder is open');
  }
  const fsPath = candidatePath(arg);
  if (fsPath === undefined) {
    return refuse(arg === undefined ? 'no board is open in the editor' : 'not a board on the local disk');
  }
  let relative: string;
  try {
    relative = await assertBoardFile(fsPath, root.fsPath);
  } catch (error) {
    if (error instanceof BoardMissingError) {
      return fail(
        `refused — ${error.message}`,
        `"${path.basename(fsPath)}" no longer exists: it was renamed or deleted. Refresh the Boards panel and try again.`,
      );
    }
    return refuse(shortReason(error, path.resolve(root.fsPath)));
  }

  const fileName = relative.split('/')[1];
  const name = artifactNameOf(fileName);
  const prompt = name === null ? null : artifactPrompt(artifactBoardPath(fileName), name);
  if (name === null || prompt === null) {
    return fail(
      'refused — the board name is outside the allowlist',
      'rename the board to use only letters, digits, ".", "_" and "-", starting with a letter or digit. Its name goes into the prompt as the artifact name.',
    );
  }

  // The agent publishes the file on disk, so unsaved edits would be left out.
  const target = path.join(root.fsPath, ...relative.split('/'));
  const document = vscode.workspace.textDocuments.find(
    (doc) => doc.uri.scheme === 'file' && samePath(doc.uri.fsPath, target),
  );
  if (document?.isDirty) {
    const pick = await ui.showWarningMessage(
      `"${fileName}" has unsaved changes. The agent publishes the file as it is on disk.`,
      { modal: true },
      SAVE_AND_COPY,
    );
    if (pick !== SAVE_AND_COPY) {
      return false;
    }
    if (!(await ui.saveDocument(document))) {
      return fail(`${fileName} was not saved`, `could not save "${fileName}", so nothing was copied.`);
    }
  }

  try {
    await ui.writeClipboard(prompt);
  } catch (error) {
    return fail(
      `the clipboard write failed — ${error instanceof Error ? error.message : String(error)}`,
      'could not write to the clipboard, so nothing was copied.',
    );
  }
  void ui.showInformationMessage(
    `Lavagna: copied a prompt to publish "${name}" as a GitHub pull request artifact. Paste it into your coding agent.`,
  );
  return true;
}
