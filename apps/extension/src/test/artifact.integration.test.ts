import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { ArtifactPromptUi, copyArtifactPrompt, windowUi } from '../presentation/commands/artifactCommand';

/**
 * The handler behind `lavagna.copyArtifactPrompt`, against the paste-workspace
 * fixture. Called directly with a recording `ui`, so the unsaved-changes
 * question can be answered, and saving or the clipboard made to fail, without
 * a real dialog.
 */
suite('copy artifact prompt (integration)', () => {
  const BOARD = '.lavagna/board.lavagna.md';
  /** A board name the allowlist refuses; created by one test, removed after it. */
  const SPACED = '.lavagna/my board.lavagna.md';
  const SENTINEL = 'clipboard before the command ran';

  function folder(): vscode.WorkspaceFolder {
    const first = vscode.workspace.workspaceFolders?.[0];
    assert.ok(first, 'no workspace folder — check `workspaceFolder` in .vscode-test.mjs');
    return first;
  }

  const uriOf = (rel: string) => vscode.Uri.joinPath(folder().uri, rel);
  const boardUri = () => uriOf(BOARD);
  const boardArg = (rel = BOARD) => ({
    name: 'Board',
    slug: 'board',
    fsPath: uriOf(rel).fsPath,
  });

  // The fixture board as committed. Every test that changes it puts it back,
  // and the teardown checks once more, so a failure here never leaves the
  // fixture edited for the suites that run after this one.
  let original: string;
  suiteSetup(() => {
    original = fs.readFileSync(boardUri().fsPath, 'utf8');
  });
  suiteTeardown(async () => {
    if (fs.readFileSync(boardUri().fsPath, 'utf8') !== original) {
      fs.writeFileSync(boardUri().fsPath, original);
    }
    fs.rmSync(uriOf(SPACED).fsPath, { force: true });
    await closeAll();
  });

  /**
   * Revert every dirty editor, and the board's even when clean (its file may
   * have just been rewritten under it), so nothing stale or dirty is left
   * behind; then close them all.
   */
  async function closeAll() {
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.uri.scheme === 'file' && (doc.isDirty || doc.uri.fsPath === boardUri().fsPath)) {
        await vscode.window.showTextDocument(doc);
        await vscode.commands.executeCommand('workbench.action.files.revert');
      }
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  }

  /** Records every message; the warning answers with `answer`. Saving and the clipboard are real unless overridden. */
  function recordingUi(answer?: string, overrides: Partial<ArtifactPromptUi> = {}) {
    const calls = { warnings: [] as string[], errors: [] as string[], infos: [] as string[] };
    const ui: ArtifactPromptUi = {
      showWarningMessage: async (message) => {
        calls.warnings.push(message);
        return answer;
      },
      showErrorMessage: async (message) => {
        calls.errors.push(message);
      },
      showInformationMessage: async (message) => {
        calls.infos.push(message);
      },
      saveDocument: windowUi.saveDocument,
      writeClipboard: windowUi.writeClipboard,
      ...overrides,
    };
    return { ui, calls };
  }

  /** Runs `body` with a known clipboard, and puts the user's clipboard back after. */
  async function withClipboard(body: () => Promise<void>) {
    const before = await vscode.env.clipboard.readText();
    try {
      await vscode.env.clipboard.writeText(SENTINEL);
      await body();
    } finally {
      await vscode.env.clipboard.writeText(before);
    }
  }

  /** Opens the board and adds an unsaved line; afterwards the file and the editor are put back. */
  async function withDirtyBoard(body: (doc: vscode.TextDocument) => Promise<void>) {
    try {
      const doc = await vscode.workspace.openTextDocument(boardUri());
      const editor = await vscode.window.showTextDocument(doc);
      await editor.edit((edit) => edit.insert(doc.lineAt(doc.lineCount - 1).range.end, 'unsaved line\n'));
      assert.ok(doc.isDirty, 'the edit did not make the board dirty');
      await body(doc);
    } finally {
      fs.writeFileSync(boardUri().fsPath, original);
      await closeAll();
      assert.strictEqual(fs.readFileSync(boardUri().fsPath, 'utf8'), original, 'the fixture was not restored');
    }
  }

  const refusedWith = (calls: { errors: string[] }, text = 'directly inside .lavagna/') =>
    calls.errors.length === 1 && calls.errors[0].includes(text);

  test('a Board from the tree puts the prompt for that board on the clipboard', async () => {
    await withClipboard(async () => {
      const { ui, calls } = recordingUi();
      assert.strictEqual(await copyArtifactPrompt(boardArg(), ui), true);
      const text = await vscode.env.clipboard.readText();
      assert.ok(text.includes('`.lavagna/board.lavagna.md`'), 'the prompt does not name the board path');
      assert.ok(text.includes('named `board`'), 'the prompt does not name the artifact');
      assert.ok(!text.includes('{{'), 'a placeholder was left unfilled');
      assert.ok(!text.includes(folder().uri.fsPath), 'the prompt carries an absolute path');
      assert.deepStrictEqual(calls.errors, []);
      assert.strictEqual(calls.infos.length, 1);
    });
  });

  test('a file Uri and a multi-select array work like the tree item', async () => {
    await withClipboard(async () => {
      assert.strictEqual(await copyArtifactPrompt(boardUri(), recordingUi().ui), true);
      assert.ok((await vscode.env.clipboard.readText()).includes('named `board`'));
    });
    await withClipboard(async () => {
      assert.strictEqual(await copyArtifactPrompt([boardArg(), { fsPath: '/elsewhere' }], recordingUi().ui), true);
      assert.ok((await vscode.env.clipboard.readText()).includes('named `board`'));
    });
  });

  test('refuses a file that is not a board', async () => {
    await withClipboard(async () => {
      const { ui, calls } = recordingUi();
      assert.strictEqual(await copyArtifactPrompt(uriOf('notes.md'), ui), false);
      assert.ok(refusedWith(calls), JSON.stringify(calls.errors));
      assert.ok(calls.errors[0].includes('notes.md is not a board file'), 'the reason is missing');
      assert.ok(!calls.errors[0].includes(folder().uri.fsPath), 'the reason carries the workspace path');
      assert.strictEqual(await vscode.env.clipboard.readText(), SENTINEL);
    });
  });

  test('a Board whose file no longer exists says so', async () => {
    await withClipboard(async () => {
      const { ui, calls } = recordingUi();
      assert.strictEqual(await copyArtifactPrompt(boardArg('.lavagna/gone.lavagna.md'), ui), false);
      assert.ok(refusedWith(calls, '"gone.lavagna.md" no longer exists'), JSON.stringify(calls.errors));
      assert.strictEqual(await vscode.env.clipboard.readText(), SENTINEL);
    });
  });

  test('refuses a board whose name is outside the allowlist', async () => {
    const spaced = uriOf(SPACED).fsPath;
    fs.writeFileSync(spaced, '# Spaced\n');
    try {
      await withClipboard(async () => {
        const { ui, calls } = recordingUi();
        assert.strictEqual(await copyArtifactPrompt(boardArg(SPACED), ui), false);
        assert.ok(refusedWith(calls, 'rename the board'), JSON.stringify(calls.errors));
        assert.strictEqual(await vscode.env.clipboard.readText(), SENTINEL);
      });
    } finally {
      fs.rmSync(spaced, { force: true });
    }
    assert.ok(!fs.existsSync(spaced));
  });

  test('refuses a Uri that is not on the local disk', async () => {
    await withClipboard(async () => {
      for (const uri of [
        boardUri().with({ scheme: 'untitled' }),
        vscode.Uri.parse('https://example.com/.lavagna/board.lavagna.md'),
      ]) {
        const { ui, calls } = recordingUi();
        assert.strictEqual(await copyArtifactPrompt(uri, ui), false, uri.toString());
        assert.ok(refusedWith(calls), JSON.stringify(calls.errors));
      }
      assert.strictEqual(await vscode.env.clipboard.readText(), SENTINEL);
    });
  });

  test('refuses arguments of any other shape without throwing', async () => {
    // A board is open here, so an empty array must not fall back to it.
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(boardUri()));
    try {
      await withClipboard(async () => {
        for (const arg of ['.lavagna/board.lavagna.md', 42, null, {}, [], [undefined], [42], { fsPath: 7 }]) {
          const { ui, calls } = recordingUi();
          assert.strictEqual(await copyArtifactPrompt(arg, ui), false, JSON.stringify(arg));
          assert.ok(refusedWith(calls), JSON.stringify(calls.errors));
        }
        assert.strictEqual(await vscode.env.clipboard.readText(), SENTINEL);
      });
    } finally {
      await closeAll();
    }
  });

  test('with no argument and no active board, refuses', async () => {
    await closeAll();
    await withClipboard(async () => {
      const { ui, calls } = recordingUi();
      assert.strictEqual(await copyArtifactPrompt(undefined, ui), false);
      assert.ok(refusedWith(calls, 'no board is open'), JSON.stringify(calls.errors));
      assert.strictEqual(await vscode.env.clipboard.readText(), SENTINEL);
    });
  });

  test('with no argument, uses the active board', async () => {
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(boardUri()));
    try {
      await withClipboard(async () => {
        assert.strictEqual(await copyArtifactPrompt(undefined, recordingUi().ui), true);
        assert.ok((await vscode.env.clipboard.readText()).includes('named `board`'));
      });
    } finally {
      await closeAll();
    }
  });

  test('a dirty board + Cancel neither saves nor copies', async () => {
    await withDirtyBoard(async (doc) => {
      await withClipboard(async () => {
        const { ui, calls } = recordingUi(undefined); // the modal's Cancel
        assert.strictEqual(await copyArtifactPrompt(boardArg(), ui), false);
        assert.strictEqual(calls.warnings.length, 1, 'the unsaved-changes question was not asked');
        assert.ok(doc.isDirty, 'the board was saved');
        assert.strictEqual(fs.readFileSync(boardUri().fsPath, 'utf8'), original);
        assert.strictEqual(await vscode.env.clipboard.readText(), SENTINEL);
      });
    });
  });

  test('a dirty board + Save and Copy saves, then copies', async () => {
    await withDirtyBoard(async (doc) => {
      await withClipboard(async () => {
        const { ui, calls } = recordingUi('Save and Copy');
        assert.strictEqual(await copyArtifactPrompt(boardArg(), ui), true);
        assert.strictEqual(calls.warnings.length, 1);
        assert.ok(!doc.isDirty, 'the board was not saved');
        assert.ok(fs.readFileSync(boardUri().fsPath, 'utf8').includes('unsaved line'), 'the edit is not on disk');
        assert.ok((await vscode.env.clipboard.readText()).includes('named `board`'));
      });
    });
  });

  test('a save that fails copies nothing', async () => {
    await withDirtyBoard(async (doc) => {
      await withClipboard(async () => {
        const { ui, calls } = recordingUi('Save and Copy', { saveDocument: async () => false });
        assert.strictEqual(await copyArtifactPrompt(boardArg(), ui), false);
        assert.ok(refusedWith(calls, 'could not save'), JSON.stringify(calls.errors));
        assert.ok(doc.isDirty);
        assert.strictEqual(await vscode.env.clipboard.readText(), SENTINEL);
      });
    });
  });

  test('a clipboard that fails is reported, not thrown', async () => {
    const { ui, calls } = recordingUi(undefined, {
      writeClipboard: async () => {
        throw new Error('clipboard unavailable');
      },
    });
    assert.strictEqual(await copyArtifactPrompt(boardArg(), ui), false);
    assert.ok(refusedWith(calls, 'could not write to the clipboard'), JSON.stringify(calls.errors));
    assert.deepStrictEqual(calls.infos, []);
  });

  test('the command is contributed where the plan puts it', () => {
    const pkg = require('../../package.json');
    const id = 'lavagna.copyArtifactPrompt';
    const onBoardFile = 'resourceFilename =~ /\\.lavagna\\.md$/ && resourceScheme == file';
    const declared = pkg.contributes.commands.find((c: { command: string }) => c.command === id);
    assert.strictEqual(declared?.title, 'Copy Prompt to Publish as GitHub Artifact');
    const item = pkg.contributes.menus['view/item/context'].find((m: { command: string }) => m.command === id);
    assert.strictEqual(item?.group, '2_share@1');
    assert.strictEqual(item?.when, 'view == lavagna.boards && viewItem == lavagnaBoard');
    const title = pkg.contributes.menus['editor/title'].find((m: { command: string }) => m.command === id);
    assert.strictEqual(title?.group, '2_share@1');
    assert.strictEqual(title?.when, onBoardFile, 'editor/title must not show on git:, untitled: or remote files');
    const palette = pkg.contributes.menus.commandPalette.find((m: { command: string }) => m.command === id);
    assert.strictEqual(palette?.when, onBoardFile, 'the palette must not offer it on git:, untitled: or remote files');
  });

  test('the fixture board is unchanged', () => {
    assert.strictEqual(fs.readFileSync(boardUri().fsPath, 'utf8'), original);
    assert.ok(!fs.existsSync(path.join(folder().uri.fsPath, SPACED)));
  });
});
