import * as assert from 'assert';
import { suite, test } from 'vitest';
import { BoardRepositoryPort } from '../../application/ports/BoardRepositoryPort';
import {
  findUnusedMediaFiles,
  MediaLibraryPort,
  migrateLooseImages,
  trashUnusedMedia,
} from '../../application/usecases/media';
import { Board } from '../../domain/boards/board';

type FakeMedia = MediaLibraryPort & { trashed: string[]; loose: string[]; images: string[] };

/** `files` loose in `.lavagna/media/`, `images` in `images/`; `failing` names throw on trash or move. */
function fakeMedia(files: string[], failing: string[] = [], images: string[] = [], boards?: { texts: Record<string, string> }): FakeMedia {
  const media: FakeMedia = {
    isAvailable: true,
    trashed: [],
    loose: [...files],
    images: [...images],
    save: async () => '',
    listFiles: async () => media.loose.filter((f) => !media.trashed.includes(f)),
    listImageFiles: async () => media.images.filter((f) => !media.trashed.includes(`images/${f}`)),
    trash: async (name) => {
      if (failing.includes(name)) {
        throw new Error('locked');
      }
      media.trashed.push(name);
    },
    trashImage: async (name) => void media.trashed.push(`images/${name}`),
    moveToImages: async (name) => {
      if (failing.includes(name)) {
        throw new Error('locked');
      }
      if (media.images.includes(name)) {
        return 'exists';
      }
      media.loose = media.loose.filter((f) => f !== name);
      media.images.push(name);
      return 'moved';
    },
    insertInBoard: async (board, text, plan) => {
      const offsets = plan(boards!.texts[board.slug]);
      for (const offset of [...offsets].reverse()) {
        boards!.texts[board.slug] = boards!.texts[board.slug].slice(0, offset) + text + boards!.texts[board.slug].slice(offset);
      }
      return offsets.length === 0 ? 'unchanged' : 'saved';
    },
  };
  return media;
}

function fakeBoards(texts: Record<string, string>, unreadable: string[] = []): BoardRepositoryPort & { texts: Record<string, string> } {
  const repo = {
    isAvailable: true,
    texts,
    list: async (): Promise<Board[]> => repo.listAll(),
    listAll: async (): Promise<Board[]> => Object.keys(repo.texts).map((slug) => ({ name: slug, slug, fsPath: `/ws/.lavagna/${slug}.lavagna.md` })),
    create: async () => { throw new Error('unused'); },
    delete: async () => {},
    existingFileNames: async () => [],
    readText: async (board: Board) => {
      if (unreadable.includes(board.slug)) {
        throw new Error('EACCES');
      }
      return repo.texts[board.slug];
    },
  };
  return repo;
}

suite('findUnusedMediaFiles', () => {
  test('lists images no board mentions, skipping non-images and dotfiles', async () => {
    const media = fakeMedia(['a.png', 'b.png', '.gitkeep', 'notes.txt']);
    const boards = fakeBoards({ one: '![c](media/a.png)' });
    assert.deepStrictEqual(await findUnusedMediaFiles(media, boards), ['b.png']);
  });

  test('images in images/ are checked too, named images/<name>', async () => {
    const media = fakeMedia(['old.png', 'gone.png'], [], ['new.png', 'spare.png']);
    const boards = fakeBoards({ one: '![c](media/old.png) ![d](media/images/new.png)' });
    assert.deepStrictEqual(await findUnusedMediaFiles(media, boards), ['images/spare.png', 'gone.png']);
  });

  test('a board that cannot be read fails the check instead of calling its images unused', async () => {
    const media = fakeMedia(['a.png']);
    const boards = fakeBoards({ one: '', two: '![c](media/a.png)' }, ['two']);
    await assert.rejects(findUnusedMediaFiles(media, boards), /EACCES/);
  });
});

suite('trashUnusedMedia', () => {
  test('trashes the confirmed names that are still unused', async () => {
    const media = fakeMedia(['a.png', 'b.png', 'c.png']);
    const boards = fakeBoards({ one: '![c](media/a.png)' });
    const result = await trashUnusedMedia(media, boards, ['b.png', 'c.png']);
    assert.deepStrictEqual(result, { trashed: ['b.png', 'c.png'], failed: [] });
    assert.deepStrictEqual(media.trashed, ['b.png', 'c.png']);
  });

  test('keeps an image a board started using after the prompt was shown', async () => {
    const media = fakeMedia(['b.png', 'c.png']);
    const boards = fakeBoards({ one: '' });
    const confirmed = await findUnusedMediaFiles(media, boards);
    boards.texts.one = '![c](media/c.png)';
    const result = await trashUnusedMedia(media, boards, confirmed);
    assert.deepStrictEqual(result.trashed, ['b.png']);
    assert.deepStrictEqual(media.trashed, ['b.png']);
  });

  test('never trashes a name that was not confirmed', async () => {
    const media = fakeMedia(['a.png', 'b.png']);
    const result = await trashUnusedMedia(media, fakeBoards({}), ['a.png']);
    assert.deepStrictEqual(media.trashed, ['a.png']);
    assert.deepStrictEqual(result.trashed, ['a.png']);
  });

  test('an image in images/ is trashed from there', async () => {
    const media = fakeMedia([], [], ['a.png', 'b.png']);
    const result = await trashUnusedMedia(media, fakeBoards({ one: '![c](media/images/b.png)' }), ['images/a.png']);
    assert.deepStrictEqual(result.trashed, ['images/a.png']);
    assert.deepStrictEqual(media.trashed, ['images/a.png']);
  });

  test('a failure on one file is reported and the others still go', async () => {
    const media = fakeMedia(['a.png', 'b.png'], ['a.png']);
    const result = await trashUnusedMedia(media, fakeBoards({}), ['a.png', 'b.png']);
    assert.deepStrictEqual(result, { trashed: ['b.png'], failed: [{ name: 'a.png', reason: 'locked' }] });
  });
});

suite('migrateLooseImages', () => {
  test('moves loose images, skips taken names, and relinks only what moved', async () => {
    const boards = fakeBoards({
      one: '![a](media/a.png)\n![b](media/b.png)\n![c](media/c.png)',
      two: 'nothing here',
    });
    const media = fakeMedia(['a.png', 'b.png', 'c.png', '.gitkeep', 'notes.txt'], ['c.png'], ['b.png'], boards);
    const result = await migrateLooseImages(media, boards);
    assert.deepStrictEqual(result.moved, ['a.png']);
    assert.deepStrictEqual(result.skipped, ['b.png']);
    assert.deepStrictEqual(result.failed, [{ name: 'c.png', reason: 'locked' }]);
    assert.deepStrictEqual(result.boardsUpdated, ['one']);
    assert.strictEqual(boards.texts.one, '![a](media/images/a.png)\n![b](media/b.png)\n![c](media/c.png)');
    assert.strictEqual(boards.texts.two, 'nothing here');
    assert.deepStrictEqual(media.loose, ['b.png', 'c.png', '.gitkeep', 'notes.txt']);
  });

  test('when the boards cannot be listed, nothing moves', async () => {
    const boards = fakeBoards({ one: '' });
    boards.listAll = async () => { throw new Error('EACCES'); };
    const media = fakeMedia(['a.png'], [], [], boards);
    await assert.rejects(migrateLooseImages(media, boards), /EACCES/);
    assert.deepStrictEqual(media.loose, ['a.png']);
  });
});
