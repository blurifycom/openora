import { createCell } from '@openora/core/contracts';

export async function* walkPages<Page, Cursor>({
  read,
  next,
}: {
  read: (after: Cursor | null) => Promise<Page>;
  next: (page: Page) => Cursor | null | undefined;
}): AsyncGenerator<Page, void, undefined> {
  const after = createCell<Cursor | null>(null);
  for (;;) {
    const page = await read(after.get());
    yield page;
    const cursor = next(page) ?? null;
    if (cursor === null) {
      return;
    }
    after.set(cursor);
  }
}
