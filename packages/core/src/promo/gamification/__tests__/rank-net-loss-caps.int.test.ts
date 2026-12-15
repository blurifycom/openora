import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { findOneOrThrow, moneyEquals } from '@openora/core/server';
import { seedDefaultWeightProfile } from '@openora/core/promo/seed/bonus';
import { createCasinoLedger, seedCasinoRound } from '../../../testing/casino-ledger-harness.js';
import { rewardDependencies } from '../../../testing/gamification-reward-harness.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { promoRankConfig, promoRankTier, type PromoRankTier } from '../schema/index.js';
import { RankPayoutService } from '../service/rank-payout.service.js';
import { RankService } from '../service/rank.service.js';
import { lastCompletePeriod } from '../shared/rank-period.js';

const DAY_MS = 86_400_000;

type TierTerms = Pick<PromoRankTier, 'dailyBonus' | 'dailyBonusPercent' | 'dailyNetLossPercent'>;

const openDatabases: TestDb[] = [];

afterEach(async () => {
  for (const testDb of openDatabases.splice(0)) {
    await testDb.drop();
  }
});

const bootRankedPlayer = async (terms: TierTerms) => {
  const testDb = await createTestDb();
  openDatabases.push(testDb);
  await seedDefaultWeightProfile(testDb.drizzle.db);
  const { drizzle, rates, audit, events, logger, grants, ledgerEligibility, walletReader } =
    rewardDependencies(testDb);
  const { db } = drizzle;
  await db.insert(promoRankTier).values({
    key: 'net-loss',
    name: 'Net loss',
    position: 0,
    currency: 'USD',
    wagerThreshold: '0',
    rakebackPercent: '0',
    monthlyBonus: '1',
    monthlyBonusPercent: '3.5',
    monthlyNetLossPercent: '1.5',
    weeklyNetLossPercent: '1.5',
    ...terms,
  });
  const terms30 = { wageringMultiplier: '1', expiryDays: 7 };
  const { payoutAnchors: anchors } = findOneOrThrow(
    await db
      .insert(promoRankConfig)
      .values({
        eligibleProducts: ['casino', 'sportsbook'],
        rewards: { daily: terms30, weekly: terms30, monthly: terms30 },
      })
      .returning({ payoutAnchors: promoRankConfig.payoutAnchors }),
    new Error('Missing rank config'),
  );
  const rank = new RankService(drizzle, rates, audit, logger, 'margin');
  const payout = new RankPayoutService(
    drizzle,
    grants,
    ledgerEligibility,
    rates,
    walletReader,
    events,
    logger,
    'margin',
  );
  const ledger = createCasinoLedger(testDb, { wagerTracking: rank });
  const closeDaily = (at: Date) => {
    const opened = lastCompletePeriod('daily', at, anchors).end;
    return new Date(opened.getTime() + DAY_MS);
  };
  const settleDaily = async (userId: string, at: Date) => {
    const events = await payout.payPeriodic('daily', closeDaily(at));
    const granted = events.find((event) => event.userId === userId && 'grantedAmount' in event);
    return granted && 'grantedAmount' in granted ? granted.grantedAmount : null;
  };
  return { testDb, ledger, settleDaily };
};

const expectDailyGrant = (actual: string | null, expected: string) => {
  if (actual === null) {
    throw new Error('daily grant missing');
  }
  expect(moneyEquals(actual, expected), actual).toBe(true);
};

describe('rank periodic bonus shares under the tier caps', () => {
  it('caps the combined house edge and net loss shares at the tier daily bonus', async () => {
    const { testDb, ledger, settleDaily } = await bootRankedPlayer({
      dailyBonus: '10',
      dailyBonusPercent: '3.5',
      dailyNetLossPercent: '1.5',
    });
    const { base } = await seedCasinoRound(testDb, '2000');
    const now = new Date();
    const bet = { ...base, amount: '1000', providerRefId: randomUUID() };
    expect(await ledger.api.bet(bet)).toMatchObject({ status: 'applied' });
    expect(await ledger.api.closeRound(base)).toMatchObject({ status: 'closed' });

    expectDailyGrant(await settleDaily(base.userId, now), '10');
  });

  it('pays only the net loss share when the tier has no house edge share', async () => {
    const { testDb, ledger, settleDaily } = await bootRankedPlayer({
      dailyBonus: '50',
      dailyBonusPercent: null,
      dailyNetLossPercent: '10',
    });
    const { base } = await seedCasinoRound(testDb, '600');
    const now = new Date();
    const bet = { ...base, amount: '200', providerRefId: randomUUID() };
    const win = { ...base, amount: '50', providerRefId: randomUUID() };
    expect(await ledger.api.bet(bet)).toMatchObject({ status: 'applied' });
    expect(await ledger.api.win(win)).toMatchObject({ status: 'applied' });
    expect(await ledger.api.closeRound(base)).toMatchObject({ status: 'closed' });

    expectDailyGrant(await settleDaily(base.userId, now), '15');
  });
});
