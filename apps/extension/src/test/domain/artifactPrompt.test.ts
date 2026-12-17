import * as assert from 'assert';
import { suite, test } from 'vitest';
import {
  ARTIFACT_PROMPT_TEMPLATE,
  artifactBoardPath,
  artifactNameOf,
  artifactPrompt,
  fillPlaceholders,
  isPublishableBoardFileName,
} from '../../domain/artifacts/artifactPrompt';

suite('artifact prompt', () => {
  test('fills both placeholders and leaves none behind', () => {
    const prompt = artifactPrompt('.lavagna/sketch.lavagna.md', 'sketch');
    assert.ok(prompt);
    assert.ok(prompt.startsWith('Publish the Lavagna board `.lavagna/sketch.lavagna.md` as a GitHub pull request artifact named `sketch`,'));
    assert.ok(prompt.includes('--name sketch --body-file ./board.md'), 'the publish command carries the name');
    assert.ok(!prompt.includes('{{'), 'a placeholder was left unfilled');
    assert.ok(!prompt.includes('}}'));
  });

  test('the template holds each placeholder where the prompt needs it', () => {
    assert.strictEqual(ARTIFACT_PROMPT_TEMPLATE.split('{{BOARD}}').length - 1, 1);
    assert.strictEqual(ARTIFACT_PROMPT_TEMPLATE.split('{{NAME}}').length - 1, 2);
  });

  test('replacement patterns in the inputs stay literal', () => {
    assert.strictEqual(
      fillPlaceholders('[{{BOARD}}] [{{NAME}}] [{{NAME}}]', "$&$'$$", '$`$1'),
      "[$&$'$$] [$`$1] [$`$1]",
    );
    // `$` is outside the allowlist, so the prompt refuses such inputs outright.
    for (const pattern of ['$&', "$'", '$$']) {
      assert.strictEqual(artifactPrompt(`.lavagna/a${pattern}.lavagna.md`, 'a'), null);
      assert.strictEqual(artifactPrompt('.lavagna/a.lavagna.md', `a${pattern}`), null);
    }
  });

  test('accepts plain board names', () => {
    for (const ok of ['sketch.lavagna.md', 'Plan_v2.lavagna.md', 'a.lavagna.md', '0-plan.b.lavagna.md']) {
      assert.strictEqual(isPublishableBoardFileName(ok), true, ok);
    }
  });

  test('rejects anything outside the allowlist', () => {
    const bad = [
      'my plan.lavagna.md', // space
      'pl`an.lavagna.md', // backtick
      'plan\n.lavagna.md', // newline
      'plan.lavagna.md\n', // trailing newline
      'pl\0an.lavagna.md', // NUL
      'pl\u2028an.lavagna.md', // line separator
      '-plan.lavagna.md', // leading dash
      '.plan.lavagna.md', // leading dot
      '..', // parent
      '..lavagna.md',
      '../plan.lavagna.md', // slash
      'sub/plan.lavagna.md',
      '..\\plan.lavagna.md', // backslash
      'città.lavagna.md', // non-ASCII
      'plan.md', // missing suffix
      'plan.lavagna.md.txt',
      '.lavagna.md', // empty stem
      '',
    ];
    for (const name of bad) {
      assert.strictEqual(isPublishableBoardFileName(name), false, JSON.stringify(name));
      assert.strictEqual(artifactNameOf(name), null, JSON.stringify(name));
    }
    assert.strictEqual(isPublishableBoardFileName(undefined), false);
    assert.strictEqual(isPublishableBoardFileName(42), false);
  });

  test('the artifact name is the file stem, not a slug', () => {
    assert.strictEqual(artifactNameOf('Plan_v2.lavagna.md'), 'Plan_v2');
    assert.strictEqual(artifactNameOf('a_b.lavagna.md'), 'a_b');
    assert.strictEqual(artifactNameOf('a-b.lavagna.md'), 'a-b');
  });

  test('the board path is relative to the workspace, with forward slashes', () => {
    assert.strictEqual(artifactBoardPath('sketch.lavagna.md'), '.lavagna/sketch.lavagna.md');
  });

  test('returns null for inputs it did not expect', () => {
    assert.strictEqual(artifactPrompt('sketch.lavagna.md', 'sketch'), null, 'not under .lavagna/');
    assert.strictEqual(artifactPrompt('/ws/.lavagna/sketch.lavagna.md', 'sketch'), null, 'absolute');
    assert.strictEqual(artifactPrompt('.lavagna/sub/sketch.lavagna.md', 'sketch'), null, 'nested');
    assert.strictEqual(artifactPrompt('.lavagna\\sketch.lavagna.md', 'sketch'), null, 'backslash');
    assert.strictEqual(artifactPrompt('.lavagna/my plan.lavagna.md', 'plan'), null, 'space in path');
    assert.strictEqual(artifactPrompt('.lavagna/sketch.lavagna.md', ''), null, 'empty name');
    assert.strictEqual(artifactPrompt('.lavagna/sketch.lavagna.md', 'ske tch'), null, 'space in name');
    assert.strictEqual(artifactPrompt('.lavagna/sketch.lavagna.md', 'sketch\n'), null, 'newline in name');
    assert.strictEqual(artifactPrompt('.lavagna/sketch.lavagna.md', '-sketch'), null, 'leading dash');
    assert.strictEqual(artifactPrompt(undefined as never, 'sketch'), null);
  });

  test('takes a path and a name only, never the board text', () => {
    assert.strictEqual(artifactPrompt.length, 2);
  });
});
