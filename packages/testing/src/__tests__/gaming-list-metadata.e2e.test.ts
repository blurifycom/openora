import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { asAdmin, bootE2e, closeE2e, readJson, type E2e, type TestClient } from '../index.js';

const FEED_METADATA = {
  gameCode: 'crash-1',
  supportsDemo: false,
  description: 'x'.repeat(20_000),
  vendor: { limits: { min: '0.10', max: '100.00' } },
};

let trimmed: E2e;
let untrimmed: E2e;
let admin: TestClient;

beforeAll(async () => {
  trimmed = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-game-list-metadata',
        path: fileURLToPath(
          new URL('./support/test-game-list-metadata-plugin.ts', import.meta.url),
        ),
      },
    ],
  });
  admin = await asAdmin(trimmed.app.app);
  untrimmed = await bootE2e();
}, 120_000);

afterAll(async () => {
  await closeE2e(trimmed);
  await closeE2e(untrimmed);
});

async function newGame(e2e: E2e, metadata: unknown) {
  const { db } = e2e.app.container.get(DRIZZLE);
  const tag = randomUUID();
  const [provider] = await db
    .insert(gameProvider)
    .values({ slug: `list-prov-${tag}`, name: `List Provider ${tag}`, isActive: true })
    .returning();
  const [created] = await db
    .insert(game)
    .values({
      name: `List Game ${tag}`,
      slug: `list-game-${tag}`,
      providerId: provider!.id,
      aggregator: 'list-e2e',
      isActive: true,
      reviewStatus: 'approved',
      metadata,
    })
    .returning();
  return { slug: created!.slug, providerId: provider!.id };
}

async function listedMetadata(res: Response) {
  expect(res.status).toBe(200);
  const { items } = (await readJson(res)) as { items: { metadata: unknown }[] };
  expect(items).toHaveLength(1);
  return items[0]!.metadata;
}

describe('game metadata in the public list', () => {
  it('carries only the keys the operator lists', async () => {
    const { providerId } = await newGame(trimmed, FEED_METADATA);

    expect(
      await listedMetadata(await trimmed.app.app.request(`/gaming/games?providerId=${providerId}`)),
    ).toStrictEqual({ gameCode: 'crash-1', supportsDemo: false });
  });

  it('trims a searched list the same way', async () => {
    const { slug } = await newGame(trimmed, FEED_METADATA);

    expect(
      await listedMetadata(await trimmed.app.app.request(`/gaming/games?q=${slug}`)),
    ).toStrictEqual({
      gameCode: 'crash-1',
      supportsDemo: false,
    });
  });

  it('sends null for metadata that is not a record', async () => {
    const { providerId } = await newGame(trimmed, ['gameCode', 'crash-1']);

    expect(
      await listedMetadata(await trimmed.app.app.request(`/gaming/games?providerId=${providerId}`)),
    ).toBeNull();
  });

  it('keeps the whole record on the game page and in the admin list', async () => {
    const { slug, providerId } = await newGame(trimmed, FEED_METADATA);

    const page = await readJson(await trimmed.app.app.request(`/gaming/games/by-slug/${slug}`));
    expect(page).toMatchObject({ slug, metadata: FEED_METADATA });
    expect(
      await listedMetadata(await admin.get(`/backoffice/gaming/games?providerId=${providerId}`)),
    ).toStrictEqual(FEED_METADATA);
  });

  it('keeps the whole record in the list until the operator sets the keys', async () => {
    const { providerId } = await newGame(untrimmed, FEED_METADATA);

    expect(
      await listedMetadata(
        await untrimmed.app.app.request(`/gaming/games?providerId=${providerId}`),
      ),
    ).toStrictEqual(FEED_METADATA);
  });
});
