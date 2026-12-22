import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE } from '@openora/core/server';
import {
  game,
  gameCategory,
  gameCategoryGame,
  gameProvider,
} from '@openora/core/casino/schema/gaming';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  newStaff,
  readJson,
  registerEligiblePlayer,
  type E2e,
  type TestClient,
} from '../index.js';

let e2e: E2e;
let admin: TestClient;
let support: TestClient;
let casinoManager: TestClient;
let player: TestClient;

beforeAll(async () => {
  e2e = await bootE2e();
  admin = await asAdmin(e2e.app.app);
  support = (await newStaff(e2e.app, 'bp-support', 'customer-support-agent')).client;
  casinoManager = (await newStaff(e2e.app, 'bp-casino', 'casino-manager')).client;
  player = (await registerEligiblePlayer(e2e, 'bp-admin-player')).client;
}, 120_000);

afterAll(() => closeE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;

const anonymous = (method: string, path: string, body: unknown) =>
  e2e.app.app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const writes = [
  ['casino', 'POST', '/backoffice/gaming/tags', { name: 'bet-path-tag' }],
  [
    'sportsbook',
    'PUT',
    '/backoffice/sportsbook/config',
    {
      enabled: true,
      currencies: [{ currency: 'USD', decimals: 2 }],
      blockedCountries: [],
      reserveTimeoutSeconds: 30,
      settlementGraceMinutes: 10,
      sessionTtlMinutes: 60,
    },
  ],
  [
    'bonus',
    'POST',
    '/backoffice/promo/offers',
    {
      key: 'bet-path-authz',
      name: 'Deposit match',
      status: 'active',
      currency: 'USD',
      allCurrencies: false,
      matchPercent: '100',
      maxGrantAmount: '1000',
      minDeposit: '10',
      requiresOptIn: true,
      terms: { wageringMultiplier: '1', expiryDays: 7 },
    },
  ],
  [
    'gamification',
    'POST',
    '/backoffice/promo/races',
    {
      name: 'Authz race',
      currency: 'USD',
      startAt: new Date(Date.now() + 3_600_000).toISOString(),
      endAt: new Date(Date.now() + 7_200_000).toISOString(),
      prizePool: '10',
      positions: [{ position: 1, prize: '10' }],
      eligibleProducts: ['casino'],
    },
  ],
] as const;

describe.each(writes)('%s admin write', (_module, method, path, body) => {
  const send = (client: TestClient, payload: unknown) =>
    client.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

  it('refuses a support agent, a player and a caller with no session, and a bad body', async () => {
    expect((await send(support, body)).status).toBe(403);
    expect((await send(player, body)).status).toBe(403);
    expect((await anonymous(method, path, body)).status).toBe(401);
    expect((await send(admin, { nonsense: true })).status).toBe(400);
    const accepted = await send(admin, body);
    expect(accepted.status, await accepted.clone().text()).toBe(200);
  });
});

async function seedCatalog() {
  const marker = randomUUID().slice(0, 8);
  const [provider] = await db()
    .insert(gameProvider)
    .values({ slug: `cat-${marker}`, name: `Provider ${marker}`, isActive: true })
    .returning();
  const names = [
    `${marker} alpha 100% wins`,
    `${marker} alpha 100x wins`,
    `${marker} beta_gold`,
    `${marker} betaXgold`,
  ];
  const games = await db()
    .insert(game)
    .values(
      names.map((name, index) => ({
        name,
        slug: `cat-${marker}-${index}`,
        providerId: provider!.id,
        aggregator: 'direct',
        isActive: true,
        reviewStatus: 'approved' as const,
      })),
    )
    .returning();
  const [category] = await db()
    .insert(gameCategory)
    .values({ slug: `cat-${marker}`, name: `Category ${marker}` })
    .returning();
  const member = games.find((row) => row.name.endsWith('beta_gold'))!;
  await db()
    .insert(gameCategoryGame)
    .values({ categoryId: category!.id, gameId: member.id, sortKey: 1 } as never);
  return { marker, categoryId: category!.id };
}

const namesOf = async (query: Record<string, string>) => {
  const res = await player.get(`/gaming/games?${new URLSearchParams(query)}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return ((await readJson(res)).items as { name: string }[]).map((row) => row.name).sort();
};

describe('catalog search', () => {
  it('filters by term and category and treats % and _ as literal characters', async () => {
    const { marker, categoryId } = await seedCatalog();

    expect(await namesOf({ q: `${marker} alpha` })).toHaveLength(2);
    expect(await namesOf({ q: `${marker} alpha 100%` })).toEqual([`${marker} alpha 100% wins`]);
    expect(await namesOf({ q: `${marker} beta_` })).toEqual([`${marker} beta_gold`]);
    expect(await namesOf({ categoryId })).toEqual([`${marker} beta_gold`]);
    expect(await namesOf({ categoryId, q: 'alpha' })).toEqual([]);
  });

  it('asks for the compliance permission before applying a geo filter in admin search', async () => {
    const search = (client: TestClient, body: Record<string, unknown>) =>
      client.post('/backoffice/gaming/games/search', body);

    const plain = await search(casinoManager, {});
    expect(plain.status, await plain.clone().text()).toBe(200);
    for (const filter of [
      { geoBlocked: true },
      { geoBlockedCountries: ['DE'] },
      { geoAvailableCountries: ['DE'] },
    ]) {
      expect((await search(casinoManager, filter)).status).toBe(403);
      expect((await search(admin, filter)).status).toBe(200);
    }
  });
});
