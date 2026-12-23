import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { DRIZZLE } from '@openora/core/server';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { lobbyCategory, lobbyCategoryGame } from '@openora/core/casino/schema/lobby';
import { asAdmin, bootE2e, closeE2e, readJson, type E2e, type TestClient } from '../index.js';

type Listed = { id: string; name: string };

let e2e: E2e;
let admin: TestClient;

beforeAll(async () => {
  e2e = await bootE2e();
  admin = await asAdmin(e2e.app.app);
}, 120_000);

afterAll(() => closeE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;
const get = (path: string) => e2e.app.app.request(path);

async function getOk(path: string) {
  const res = await get(path);
  expect(res.status).toBe(200);
  return readJson(res);
}

const searchGames = async (term: string): Promise<Listed[]> =>
  (await getOk(`/gaming/games?q=${encodeURIComponent(term)}`)).items;
const searchLobby = (term: string): Promise<Listed[]> =>
  getOk(`/lobby/search?q=${encodeURIComponent(term)}`);

async function newGames(count: number) {
  const tag = randomUUID();
  const [provider] = await db()
    .insert(gameProvider)
    .values({ slug: `search-prov-${tag}`, name: 'Search Provider', isActive: true })
    .returning();
  const games = await db()
    .insert(game)
    .values(
      Array.from({ length: count }, (_, index) => ({
        name: `Neon ${tag} ${String(index).padStart(4, '0')}`,
        slug: `neon-${tag}-${index}`,
        providerId: provider!.id,
        aggregator: 'search-e2e',
        isActive: true,
        reviewStatus: 'approved' as const,
      })),
    )
    .returning();
  return { tag, games };
}

async function newLobbyCategory(count: number) {
  const { tag, games } = await newGames(count);
  const [category] = await db()
    .insert(lobbyCategory)
    .values({ name: 'Paged', slug: `paged-${tag}` })
    .returning();
  await db()
    .insert(lobbyCategoryGame)
    .values(
      games.map(({ id }, index) => ({
        categoryId: category!.id,
        gameId: id,
        sortOrder: count - index,
      })),
    );
  return {
    path: `/lobby/categories/${category!.slug}`,
    ordered: games.map(({ id }) => id).reverse(),
  };
}

const ids = (games: Listed[]) => games.map(({ id }) => id);

describe('lobby category games', () => {
  it('come a page at a time in the lobby order', async () => {
    const { path, ordered } = await newLobbyCategory(5);

    const first = await getOk(`${path}?page=1&limit=2`);
    const last = await getOk(`${path}?page=3&limit=2`);

    expect(first).toMatchObject({ total: 5, page: 1, limit: 2 });
    expect(ids(first.games)).toStrictEqual(ordered.slice(0, 2));
    expect(ids(last.games)).toStrictEqual(ordered.slice(4));
  });

  it('stop at 500 for a caller that asks for no page', async () => {
    const { path, ordered } = await newLobbyCategory(501);

    const body = await getOk(path);

    expect(body).toMatchObject({ total: 501, page: 1, limit: 500 });
    expect(ids(body.games)).toStrictEqual(ordered.slice(0, 500));
  });

  it('count only the games a player can open', async () => {
    const { path, ordered } = await newLobbyCategory(3);
    await db().update(game).set({ isActive: false }).where(eq(game.id, ordered[0]!));

    const body = await getOk(`${path}?limit=2`);

    expect(body.total).toBe(2);
    expect(ids(body.games)).toStrictEqual(ordered.slice(1));
  });

  it('refuse a page larger than the limit and an unknown category', async () => {
    const { path } = await newLobbyCategory(1);

    expect((await get(`${path}?limit=501`)).status).toBe(400);
    expect((await get(`/lobby/categories/missing-${randomUUID()}`)).status).toBe(404);
  });

  it('are served from the catalog cache until the catalog changes', async () => {
    const { path, ordered } = await newLobbyCategory(1);
    await getOk(path);

    await db().update(game).set({ name: 'Renamed' }).where(eq(game.id, ordered[0]!));
    expect((await getOk(path)).games[0].name).not.toBe('Renamed');

    await admin.post('/backoffice/gaming/tags', { name: `flush-${randomUUID()}` });
    expect((await getOk(path)).games[0].name).toBe('Renamed');
  });
});

describe.each([
  ['the game list', searchGames],
  ['the lobby', searchLobby],
])('searching %s', (_label, search) => {
  it('serves the same term from the cache whatever its case and spacing', async () => {
    const { tag, games } = await newGames(1);
    expect(ids(await search(`Neon ${tag}`))).toStrictEqual([games[0]!.id]);

    await db().update(game).set({ isActive: false }).where(eq(game.id, games[0]!.id));
    expect(ids(await search(`  nEON   ${tag.toUpperCase()} `))).toStrictEqual([games[0]!.id]);
  });

  it('hides a game an admin switches off at once', async () => {
    const { tag, games } = await newGames(1);
    expect(await search(tag)).toHaveLength(1);

    const res = await admin.patch(`/backoffice/gaming/games/${games[0]!.id}`, { isActive: false });
    expect(res.status).toBe(200);

    expect(await search(tag)).toStrictEqual([]);
  });
});

describe('a visitor who keeps searching', () => {
  it('is refused after 300 searches in a minute and can still browse', async () => {
    const statuses: number[] = [];
    for (let batch = 0; batch < 16; batch += 1) {
      const responses = await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
          get(index % 2 === 0 ? '/lobby/search?q=neon' : '/gaming/games?q=neon'),
        ),
      );
      statuses.push(...responses.map(({ status }) => status));
    }

    expect(statuses).toContain(429);
    expect(statuses.filter((status) => status === 200).length).toBeLessThanOrEqual(300);
    expect((await get('/lobby/search?q=neon')).status).toBe(429);
    expect((await get('/gaming/games?q=neon')).status).toBe(429);
    expect((await get('/gaming/games')).status).toBe(200);
  });
});
