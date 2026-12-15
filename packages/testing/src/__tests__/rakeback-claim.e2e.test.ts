import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WAGER_TRACKING } from '@openora/core/contracts';
import { loadExtensions, DRIZZLE } from '@openora/core/server';
import { gamification } from '@openora/core/promo/contracts';
import { wallet, walletBalance } from '@openora/core/wallet/schema';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  eventually,
  playEligibilityProjected,
  registerAndMaterializePlayer,
  uniqueUsername,
  type E2e,
  type TestClient,
} from '../index.js';

const RANK_LADDER_PATH = '/backoffice/promo/ranks';
const RANK_CONFIG_PATH = '/backoffice/promo/ranks/config';
const SUMMARY_PATH = '/promo/rakeback';
const CLAIM_PATH = '/promo/rakeback/claim';
const STAKE = '100';
const RTP = '0.9';

let e2e: E2e;
let admin: TestClient;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-rakeback-claim',
        path: fileURLToPath(new URL('../test-rakeback-claim-plugin.ts', import.meta.url)),
      },
    ],
  });
  admin = await asAdmin(e2e.app.app);
}, 120_000);

afterAll(() => closeE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;

async function rakebackPlayer() {
  const account = await registerAndMaterializePlayer(e2e.app, {
    email: `${uniqueUsername('rakeback')}@example.test`,
  });
  await eventually(() => playEligibilityProjected(e2e, account.userId));
  const res = await admin.put(RANK_LADDER_PATH, {
    currency: 'USD',
    tiers: [
      {
        key: 'bronze',
        name: 'Bronze',
        wagerThreshold: '0',
        rakebackPercent: '1',
        dailyBonus: null,
        weeklyBonus: null,
        monthlyBonus: null,
        levelUpBonus: null,
        dailyBonusPercent: null,
      },
    ],
  });
  expect(res.status).toBe(200);
  const config = await admin.put(RANK_CONFIG_PATH, {
    payoutCurrency: 'USD',
    eligibleProducts: ['casino'],
    rakebackEligibleProducts: ['casino'],
    rankChallengeEligibleProducts: ['casino'],
    rewards: {},
  });
  expect(config.status).toBe(200);
  return account;
}

async function recordCasinoStake(userId: string) {
  await db().transaction((tx) =>
    e2e.app.container.get(WAGER_TRACKING).recordWager(tx, {
      userId,
      currency: 'USD',
      amount: STAKE,
      weightedAmount: STAKE,
      realAmount: STAKE,
      round: { providerName: 'e2e-provider', externalRoundId: randomUUID() },
      context: { provider: 'e2e-provider', product: 'casino', rtp: RTP },
    }),
  );
}

async function usdBalance(userId: string) {
  const [row] = await db()
    .select({ amount: walletBalance.amount })
    .from(walletBalance)
    .innerJoin(wallet, eq(wallet.id, walletBalance.walletId))
    .where(and(eq(wallet.userId, userId), eq(walletBalance.currency, 'USD')));
  return Number(row?.amount ?? '0');
}

describe('rakeback claim', () => {
  it('credits the accrued rakeback once and refuses a second claim with nothing to claim', async () => {
    const player = await rakebackPlayer();
    await recordCasinoStake(player.userId);

    const before = gamification.RakebackSummarySchema.parse(
      await (await player.client.get(SUMMARY_PATH)).json(),
    );
    expect(before.unclaimed.map((row) => Number(row.amount))).toEqual([expect.closeTo(0.1, 9)]);
    const balanceBefore = await usdBalance(player.userId);

    const claimed = await player.client.post(CLAIM_PATH, { idempotencyKey: randomUUID() });
    expect(claimed.status).toBe(200);
    const paid = gamification.RakebackClaimResultSchema.parse(await claimed.json()).paid;
    expect(paid.map((row) => [row.currency, Number(row.amount)])).toEqual([
      ['USD', expect.closeTo(0.1, 9)],
    ]);
    expect(await usdBalance(player.userId)).toBeCloseTo(balanceBefore + 0.1, 6);

    const again = await player.client.post(CLAIM_PATH, { idempotencyKey: randomUUID() });
    expect(again.status).toBe(409);
    expect(await usdBalance(player.userId)).toBeCloseTo(balanceBefore + 0.1, 6);
    const after = gamification.RakebackSummarySchema.parse(
      await (await player.client.get(SUMMARY_PATH)).json(),
    );
    expect(after.unclaimed).toEqual([]);
  });
});
