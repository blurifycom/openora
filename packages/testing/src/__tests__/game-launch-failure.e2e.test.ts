import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { WALLET_COMMANDS } from '@openora/core/contracts';
import { DRIZZLE, findOneOrThrow, loadExtensions, moneyEquals } from '@openora/core/server';
import { backfillLedgerGames } from '@openora/core/casino/seed/gaming';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { wallet, walletBalance } from '@openora/core/wallet/schema';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  readJson,
  registerEligiblePlayer,
  type E2e,
  type TestClient,
} from '../index.js';
import { launchFailures } from './support/test-failing-game-launch-plugin.js';

let e2e: E2e;
let admin: TestClient;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-failing-game-launch',
        path: fileURLToPath(
          new URL('./support/test-failing-game-launch-plugin.ts', import.meta.url),
        ),
      },
    ],
  });
  admin = await asAdmin(e2e.app.app);
}, 120_000);

afterAll(() => closeE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;

async function balanceIs(userId: string, amount: string) {
  const [row] = await db()
    .select({ amount: walletBalance.amount })
    .from(walletBalance)
    .innerJoin(wallet, eq(wallet.id, walletBalance.walletId))
    .where(and(eq(wallet.userId, userId), eq(walletBalance.currency, 'USD')));
  return moneyEquals(row?.amount ?? '0', amount);
}

async function newGame() {
  const provider = findOneOrThrow(
    await db()
      .insert(gameProvider)
      .values({ slug: `studio-${randomUUID()}`, name: 'Studio', isActive: true })
      .returning(),
    new Error('Missing seeded provider'),
  );
  const created = findOneOrThrow(
    await db()
      .insert(game)
      .values({
        name: 'Failing Launch Game',
        slug: `failing-launch-${randomUUID()}`,
        providerId: provider.id,
        aggregator: 'direct',
        isActive: true,
        reviewStatus: 'approved',
      })
      .returning(),
    new Error('Missing seeded game'),
  );
  await backfillLedgerGames(db());
  return created.id;
}

async function startFailing(failure: 'refused' | 'timeout') {
  const player = await registerEligiblePlayer(e2e, `launch-${failure}`);
  await db().transaction((tx) =>
    e2e.app.container.get(WALLET_COMMANDS).credit(tx, {
      userId: player.userId,
      amount: '100',
      currency: 'USD',
      type: 'win',
      allowNewCurrency: true,
      allowNewWallet: true,
      providerRef: { providerName: 'fixture', providerRefId: randomUUID() },
    }),
  );
  const gameId = await newGame();
  launchFailures.set(gameId, failure);
  const res = await player.client.post('/gaming/rounds/start', {
    gameId,
    currency: 'USD',
    betAmount: '10',
  });
  const { items } = await readJson(
    await admin.get('/wallet/reconciliation?kind=round_launch_unconfirmed&limit=100'),
  );
  return { player, res, findings: items };
}

it('a refused launch answers with its reason and gives the stake back', async () => {
  const { player, res, findings } = await startFailing('refused');

  expect(res.status, await res.clone().text()).toBe(409);
  expect(await readJson(res)).toMatchObject({ data: { reason: 'launch_refused' } });
  expect(await balanceIs(player.userId, '100')).toBe(true);
  expect(findings).toEqual([]);
});

it('a launch nobody answered keeps the stake and shows the round to staff', async () => {
  const { player, res, findings } = await startFailing('timeout');

  expect(res.status).toBe(500);
  expect(await res.text()).not.toContain('did not answer');
  expect(await balanceIs(player.userId, '90')).toBe(true);
  expect(findings).toHaveLength(1);
  expect(findings[0]).toMatchObject({ status: 'open', playerId: expect.any(String) });
  expect(moneyEquals(findings[0].amount, '10')).toBe(true);
});
