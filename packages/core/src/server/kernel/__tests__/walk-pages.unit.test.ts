import { describe, expect, it, vi } from 'vitest';
import { foldAsync } from '../fold-async.js';
import { walkPages } from '../walk-pages.js';

const IDS = [1, 2, 3, 4, 5];
const SIZE = 2;

function pagesOf(ids: readonly number[]) {
  const read = vi.fn(async (after: number | null) =>
    ids.filter((id) => after === null || id > after).slice(0, SIZE),
  );
  const next = (page: number[]) => (page.length < SIZE ? null : page.at(-1));
  return { read, pages: () => walkPages({ read, next }) };
}

const collect = <Page>(pages: AsyncIterable<Page>) =>
  foldAsync(pages, { seed: [] as Page[], step: (seen, page) => [...seen, page] });

describe('walkPages', () => {
  it('reads each page after the last row of the one before it', async () => {
    const { read, pages } = pagesOf(IDS);
    expect(await collect(pages())).toEqual([[1, 2], [3, 4], [5]]);
    expect(read.mock.calls).toEqual([[null], [2], [4]]);
  });

  it('ends on an empty page when the rows fill the last page exactly', async () => {
    const { read, pages } = pagesOf(IDS.slice(0, 4));
    expect(await collect(pages())).toEqual([[1, 2], [3, 4], []]);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('reads the next page only after the current one is handled', async () => {
    const { read, pages } = pagesOf(IDS);
    const readsSeen = await foldAsync(pages(), {
      seed: [] as number[],
      step: (seen) => [...seen, read.mock.calls.length],
    });
    expect(readsSeen).toEqual([1, 2, 3]);
  });

  it('reads no page past an early stop', async () => {
    const { read, pages } = pagesOf(IDS);
    await foldAsync(pages(), { seed: 0, step: (seen) => seen + 1, until: (seen) => seen === 1 });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('continues after a cursor that is falsy but not null', async () => {
    const read = vi.fn(async (after: number | null) => (after === null ? [0] : []));
    const pages = walkPages({ read, next: (page) => page.at(-1) });
    expect(await collect(pages)).toEqual([[0], []]);
  });
});
