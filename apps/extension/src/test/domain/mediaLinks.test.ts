import * as assert from 'assert';
import { suite, test } from 'vitest';
import { planImageMigration, rewriteMediaLinks } from '../../domain/media/mediaLinks';

suite('planImageMigration', () => {
  test('moves loose images; dotfiles and non-images stay', () => {
    const plan = planImageMigration(['a.png', 'b.JPG', '.gitkeep', '.hidden.png', 'notes.md', 'images'], []);
    assert.deepStrictEqual(plan, { move: ['a.png', 'b.JPG'], collisions: [] });
  });

  test('a name already in images/ is a collision, whatever its case or Unicode form', () => {
    const plan = planImageMigration(['a.png', 'B.png', 'Café.png', 'd.png'], ['a.png', 'b.png', 'Café.png']);
    assert.deepStrictEqual(plan, { move: ['d.png'], collisions: ['a.png', 'B.png', 'Café.png'] });
  });
});

suite('rewriteMediaLinks', () => {
  const moved = ['a.png', 'my shot.png', 'my_pic.png', 'x(1).png', 'été.png'];

  test('markdown images and links, with titles, queries and fragments', () => {
    const text = '![canvas](media/a.png)\n[open](media/a.png "t") ![x](media/a.png?v=2#top)';
    assert.strictEqual(
      rewriteMediaLinks(text, moved),
      '![canvas](media/images/a.png)\n[open](media/images/a.png "t") ![x](media/images/a.png?v=2#top)',
    );
  });

  test('HTML img src, angle-bracket targets and reference definitions', () => {
    const text = '<img src="media/a.png"> <img src=\'media/a.png\'/> ![b](<media/my shot.png>)\n[ref]: media/a.png';
    assert.strictEqual(
      rewriteMediaLinks(text, moved),
      '<img src="media/images/a.png"> <img src=\'media/images/a.png\'/> ![b](<media/images/my shot.png>)\n[ref]: media/images/a.png',
    );
  });

  test('percent-encoded, markdown-escaped and decomposed names', () => {
    const text = '![a](media/my%20shot.png) ![b](media/my\\_pic.png) ![c](media/x\\(1\\).png) ![d](media/%C3%A9t%C3%A9.png) ![e](media/été.png)';
    assert.strictEqual(
      rewriteMediaLinks(text, moved),
      '![a](media/images/my%20shot.png) ![b](media/images/my\\_pic.png) ![c](media/images/x\\(1\\).png) ![d](media/images/%C3%A9t%C3%A9.png) ![e](media/images/été.png)',
    );
  });

  test('./media and .lavagna/media spellings', () => {
    const text = '![a](./media/a.png) ![b](.lavagna/media/a.png) ![c](../.lavagna/media/A.PNG)';
    assert.strictEqual(
      rewriteMediaLinks(text, moved),
      '![a](./media/images/a.png) ![b](.lavagna/media/images/a.png) ![c](../.lavagna/media/images/A.PNG)',
    );
  });

  test('names that did not move, longer names and other folders are left alone', () => {
    const text = [
      '![a](media/b.png)',
      '![b](media/aa.png) ![c](media/a.png.bak) ![d](media/a.pngx)',
      '![e](foo-media/a.png) ![f](docs/media/a.png) ![g](xmedia/a.png)',
      '![h](media/images/a.png) ![i](media/sub/a.png)',
    ].join('\n');
    assert.strictEqual(rewriteMediaLinks(text, moved), text);
  });

  test('is idempotent', () => {
    const text = '![a](media/a.png) <img src="media/my%20shot.png">';
    const once = rewriteMediaLinks(text, moved);
    assert.strictEqual(rewriteMediaLinks(once, moved), once);
  });

  test('nothing moved, nothing changes', () => {
    assert.strictEqual(rewriteMediaLinks('![a](media/a.png)', []), '![a](media/a.png)');
  });
});
