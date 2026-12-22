import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOneOrThrow, moneyEquals } from '@openora/core/server';
import { promoWeight, promoWeightProfile, promoGrant } from '@openora/core/promo/schema/bonus';
import { seedDefaultWeightProfile } from '@openora/core/promo/seed/bonus';
import { createCasinoLedger, seedCasinoRound } from '../../../testing/casino-ledger-harness.js';
import { rewardDependencies } from '../../../testing/gamification-reward-harness.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { promoPlayerRank, promoRankConfig, promoRankTier } from '../schema/index.js';
import type { RankDeps } from '../service/rank/rank.types.js';
import { rankWagerPort } from '../wiring/rank.js';

let testDb: TestDb;
let ledger: ReturnType<typeof createCasinoLedger>;
let rank: RankDeps;

beforeAll(async () => {
  testDb = await createTestDb();
  await seedDefaultWeightProfile(testDb.drizzle.db);
  const { drizzle, rates, audit, logger } = rewardDependencies(testDb);
  await drizzle.db.insert(promoRankTier).values({
    key: 'progress-basis',
    name: 'Progress basis',
    position: 0,
    currency: 'USD',
    wagerThreshold: '0',
    rakebackPercent: '0',
    dailyBonusPercent: '3.5',
    dailyNetLossPercent: '1.5',
    weeklyNetLossPercent: '1.5',
    monthlyBonus: '1',
    monthlyBonusPercent: '3.5',
    monthlyNetLossPercent: '1.5',
  });
  const terms = { wageringMultiplier: '1', expiryDays: 7 };
  await drizzle.db.insert(promoRankConfig).values({
    eligibleProducts: ['casino', 'sportsbook'],
    rewards: { daily: terms, weekly: terms, monthly: terms },
  });
  rank = { drizzle, rates, audit, logger, periodicBasis: 'flat', progressBasis: 'real' };
  ledger = createCasinoLedger(testDb, { wagerTracking: rankWagerPort(rank) });
});

afterAll(async () => testDb?.drop());

async function bonusGrantOf(userId: string, amount: string) {
  const { db } = testDb.drizzle;
  const profile = findOneOrThrow(
    await db.insert(promoWeightProfile).values({ name: randomUUID() }).returning(),
    new Error('Missing weight profile'),
  );
  await db.insert(promoWeight).values({
    profileId: profile.id,
    scope: 'product',
    scopeRef: 'casino',
    contributionPercent: '100',
  });
  const outcome = await db.transaction((tx) =>
    ledger.grants.grant(tx, {
      userId,
      currency: 'USD',
      amount,
      source: 'deposit',
      sourceRef: randomUUID(),
      actor: { type: 'system' },
      terms: {
        wageringMultiplier: '5',
        expiryDays: 30,
        weightProfileId: profile.id,
        excludedProducts: [],
      },
    }),
  );
  if (!outcome.ok) {
    throw new Error('Grant refused: ' + outcome.reason);
  }
  return outcome.grantId;
}

type SeededRound = Awaited<ReturnType<typeof seedCasinoRound>>['base'];

async function settleStake(base: SeededRound, amount: string) {
  const round = { ...base, externalRoundId: randomUUID() };
  await ledger.api.bet({ ...round, amount, providerRefId: randomUUID() });
  await ledger.api.closeRound(round);
}

describe('rank progress basis', () => {
  it('counts only the own-money part of each stake toward lifetime progress when the basis is real', async () => {
    const { base, balance } = await seedCasinoRound(testDb, '25');
    const grantId = await bonusGrantOf(base.userId, '25');

    await settleStake(base, '10');
    await settleStake(base, '10');
    await settleStake(base, '10');

    const [bonus] = await testDb.drizzle.db
      .select({ bonusBalance: promoGrant.bonusBalance })
      .from(promoGrant)
      .where(eq(promoGrant.id, grantId));
    expect(bonus).toBeDefined();
    expect(bonus !== undefined && moneyEquals(bonus.bonusBalance, '20')).toBe(true);
    const realLeft = await balance();
    expect(realLeft).toBeDefined();
    expect(realLeft !== undefined && moneyEquals(realLeft, '0')).toBe(true);

    const [progress] = await testDb.drizzle.db
      .select({ lifetimeWagered: promoPlayerRank.lifetimeWagered })
      .from(promoPlayerRank)
      .where(eq(promoPlayerRank.userId, base.userId));
    expect(progress).toBeDefined();
    expect(progress !== undefined && moneyEquals(progress.lifetimeWagered, '25')).toBe(true);
  });
});
