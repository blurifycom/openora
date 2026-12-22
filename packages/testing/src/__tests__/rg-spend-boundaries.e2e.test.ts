import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { backfillLedgerGames } from '@openora/core/casino/seed/gaming';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { walletTransaction } from '@openora/core/wallet/schema';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  readJson,
  registerEligiblePlayer,
  type E2e,
  type TestClient,
} from '../index.js';

type Player = Awaited<ReturnType<typeof registerEligiblePlayer>>;

let e2e: E2e;
let admin: TestClient;
let gameId: Uuid;

const db = () => e2e.app.container.get(DRIZZLE).db;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-exchange-rate-provider',
        path: fileURLToPath(new URL('../test-exchange-rate-provider-plugin.ts', import.meta.url)),
      },
    ],
  });
  admin = await asAdmin(e2e.app.app);
  const [provider] = await db()
    .insert(gameProvider)
    .values({ slug: `rg-prov-${randomUUID()}`, name: 'RG Provider', isActive: true })
    .returning();
  const [created] = await db()
    .insert(game)
    .values({
      name: 'RG Game',
      slug: `rg-game-${randomUUID()}`,
      providerId: provider?.id ?? '',
      aggregator: 'rg-e2e',
      isActive: true,
      reviewStatus: 'approved',
    })
    .returning();
  gameId = created?.id ?? '';
  await backfillLedgerGames(db());
}, 120_000);

afterAll(() => closeE2e(e2e));

const deposit = ({ client }: Player, amount: string, currency = 'USD') =>
  client.post('/wallet/deposit', { amount, currency, idempotencyKey: randomUUID() });

const stake = ({ client }: Player, betAmount: string, currency = 'USD') =>
  client.post('/gaming/rounds/start', { gameId, currency, betAmount });

const expectStatus = async (res: Response, status: number) => {
  expect(res.status, await res.clone().text()).toBe(status);
};

async function setLimit({ client }: Player, type: string, amount: string) {
  const res = await client.put('/compliance/limits', {
    type,
    period: 'daily',
    amount,
    currency: 'USD',
    minutes: null,
  });
  await expectStatus(res, 200);
}

const elapseWindow = ({ userId }: Player) =>
  db().transaction(async (trx) => {
    await trx.execute(sql`set local session_replication_role = replica`);
    await trx
      .update(walletTransaction)
      .set({ createdAt: sql`${walletTransaction.createdAt} - interval '2 days'` })
      .where(
        sql`${walletTransaction.walletId} in (select id from wallet where user_id = ${userId})`,
      );
  });

async function refusedWith(res: Response, type: string) {
  const body = await readJson(res.clone());
  expect(res.status, JSON.stringify(body)).toBe(409);
  expect(body).toMatchObject({ data: { limitType: type, period: 'daily' } });
}

describe('a deposit limit across two currencies', () => {
  it('accepts up to the limit, refuses one cent over, and frees up after the window', async () => {
    const player = await registerEligiblePlayer(e2e, 'rg-dep');
    await setLimit(player, 'deposit', '100');

    await expectStatus(await deposit(player, '40'), 200);
    await refusedWith(await deposit(player, '30.01', 'EUR'), 'deposit');
    await expectStatus(await deposit(player, '30', 'EUR'), 200);
    await refusedWith(await deposit(player, '0.01'), 'deposit');
    await refusedWith(await deposit(player, '0.01', 'EUR'), 'deposit');

    await elapseWindow(player);
    await expectStatus(await deposit(player, '100'), 200);
    await refusedWith(await deposit(player, '0.01'), 'deposit');
  });
});

describe.each(['wager', 'loss'])('a %s limit across two currencies', (type) => {
  it('accepts up to the limit, refuses one cent over, and frees up after the window', async () => {
    const player = await registerEligiblePlayer(e2e, `rg-${type}`);
    await expectStatus(await deposit(player, '500'), 200);
    await expectStatus(await deposit(player, '100', 'EUR'), 200);
    await setLimit(player, type, '100');

    await expectStatus(await stake(player, '40'), 200);
    await refusedWith(await stake(player, '30.01', 'EUR'), type);
    await expectStatus(await stake(player, '30', 'EUR'), 200);
    await refusedWith(await stake(player, '0.01'), type);
    await refusedWith(await stake(player, '0.01', 'EUR'), type);

    await elapseWindow(player);
    await expectStatus(await stake(player, '100'), 200);
    await refusedWith(await stake(player, '0.01'), type);
  });
});

describe('a self-excluded player', () => {
  it('is refused a deposit and a stake and nothing moves', async () => {
    const player = await registerEligiblePlayer(e2e, 'rg-excluded');
    await expectStatus(await deposit(player, '50'), 200);
    await expectStatus(
      await admin.post(`/compliance/players/${player.userId}/self-exclusion`, {
        isPermanent: true,
        reason: 'player request',
        confirm: true,
      }),
      200,
    );

    for (const res of [await deposit(player, '1'), await stake(player, '1')]) {
      await expectStatus(res, 401);
    }
    const rows = await db()
      .select({ type: walletTransaction.type })
      .from(walletTransaction)
      .where(
        sql`${walletTransaction.walletId} in (select id from wallet where user_id = ${player.userId})`,
      );
    expect(rows).toHaveLength(1);
  });
});
