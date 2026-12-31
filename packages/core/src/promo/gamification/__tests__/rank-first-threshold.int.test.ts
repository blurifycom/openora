import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { asc, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS, isoDay, type Uuid, type WagerTrackingArgs } from '@openora/core/contracts';
import { seedCasinoRound } from '../../../testing/casino-ledger-harness.js';
import { rewardDependencies } from '../../../testing/gamification-reward-harness.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { seedDefaultWeightProfile } from '@openora/core/promo/seed/bonus';
import { promoGrant } from '@openora/core/promo/schema/bonus';
import {
  promoPlayerRank,
  promoPlayerStreak,
  promoRakebackAccrual,
  promoRankLevelUp,
  promoRankTier,
} from '../schema/index.js';
import { seedRankLadder, seedStreakConfig } from '../seed/index.js';
import { PlayerRankReaderService } from '../service/player-rank-reader.service.js';
import { RakebackService } from '../service/rakeback.service.js';
import { RankAdminService } from '../service/rank-admin.service.js';
import { RankPayoutService } from '../service/rank-payout.service.js';
import { RankService } from '../service/rank.service.js';

const ZERO_TIER_BACKFILL = new URL(
  '../drizzle/migrations/0030_rank_zero_tier_announced_backfill.sql',
  import.meta.url,
);

let testDb: TestDb;

beforeEach(async () => {
  testDb = await createTestDb();
  await seedDefaultWeightProfile(testDb.drizzle.db);
});

afterEach(async () => testDb?.drop());

const wager = (userId: Uuid, amount: string) =>
  ({
    userId,
    currency: 'USD',
    amount,
    realAmount: amount,
    weightedAmount: amount,
    context: { product: 'casino', provider: 'test', rtp: '0.96' },
    round: { providerName: 'test', externalRoundId: randomUUID() },
  }) satisfies WagerTrackingArgs;

const seedLadder = (firstThreshold: string) =>
  seedRankLadder(testDb.drizzle.db, {
    currency: 'USD',
    tiers: [
      {
        key: 'bronze',
        name: 'Bronze',
        wagerThreshold: firstThreshold,
        rakebackPercent: '10',
        dailyBonus: '3',
        levelUpBonus: '5',
      },
      { key: 'silver', name: 'Silver', wagerThreshold: '1000', rakebackPercent: '20' },
    ],
    config: {
      eligibleProducts: ['casino'],
      rewards: {
        daily: { wageringMultiplier: '1', expiryDays: 7 },
        levelUp: { wageringMultiplier: '1', expiryDays: 7 },
      },
    },
  });

async function arrange(firstThreshold: string) {
  const deps = rewardDependencies(testDb);
  const { drizzle, rates, audit, events, logger, grants, ledgerEligibility, walletReader } = deps;
  const { db } = drizzle;
  await seedLadder(firstThreshold);
  await seedStreakConfig(db, {
    enabled: true,
    dailyMinWager: '1',
    eligibleProducts: ['casino'],
    rakebackMilestones: [{ day: 1, unrankedRatePercent: '5', rankedUpliftPercent: '50' }],
    fixedRewards: [],
  });
  const {
    base: { userId },
  } = await seedCasinoRound(testDb, '500');
  await db
    .insert(promoPlayerStreak)
    .values({ userId, current: 1, best: 1, lastQualifyingDay: isoDay(new Date()) });

  const rank = new RankService(drizzle, rates, audit, logger);
  const rakeback = new RakebackService(() => undefined, logger, audit, {
    basis: 'margin',
    payout: 'claim',
  });
  const payout = new RankPayoutService(
    drizzle,
    grants,
    ledgerEligibility,
    rates,
    walletReader,
    events,
    logger,
  );
  const admin = new RankAdminService(drizzle, audit);
  const reader = new PlayerRankReaderService(drizzle);

  const bet = async (amount: string) => {
    const args = wager(userId, amount);
    await db.transaction(async (tx) => {
      await rank.recordWager(tx, args);
      await rakeback.recordWager(tx, args);
    });
    const [accrual] = await db
      .select()
      .from(promoRakebackAccrual)
      .where(eq(promoRakebackAccrual.externalRoundId, args.round.externalRoundId));
    return accrual;
  };
  const moveFirstThreshold = async (wagerThreshold: string) => {
    const { currency, tiers } = await admin.get();
    await admin.set(randomUUID(), {
      currency,
      tiers: tiers.map(({ position, ...tier }) =>
        position === 0 ? { ...tier, wagerThreshold } : tier,
      ),
    });
  };
  const heldTier = async () => {
    const [row] = await db
      .select({ key: promoRankTier.key })
      .from(promoPlayerRank)
      .innerJoin(promoRankTier, eq(promoRankTier.id, promoPlayerRank.tierId))
      .where(eq(promoPlayerRank.userId, userId));
    return row?.key ?? null;
  };
  const levelUps = () =>
    db
      .select({ key: promoRankTier.key })
      .from(promoRankLevelUp)
      .innerJoin(promoRankTier, eq(promoRankTier.id, promoRankLevelUp.tierId))
      .where(eq(promoRankLevelUp.userId, userId))
      .orderBy(asc(promoRankTier.position));
  const grantsHeld = () => db.select().from(promoGrant).where(eq(promoGrant.userId, userId));
  const tomorrow = () => new Date(Date.now() + DAY_MS);

  return {
    userId,
    payout,
    reader,
    rank,
    bet,
    moveFirstThreshold,
    heldTier,
    levelUps,
    grantsHeld,
    tomorrow,
  };
}

describe('a ladder whose first tier starts above zero', () => {
  it('pays the unranked streak rate below the threshold and the tier rate from the crossing bet on', async () => {
    const player = await arrange('100');

    const below = await player.bet('99');
    expect(below).toMatchObject({
      streakMode: 'unranked',
      basis: 'margin',
      amount: '0.198000000000000000',
    });
    expect(await player.heldTier()).toBeNull();
    expect(await player.reader.getRankName(player.userId)).toBeNull();
    expect((await player.rank.getForPlayer(player.userId)).tierId).toBeNull();
    expect(await player.levelUps()).toEqual([]);
    expect(await player.payout.announceRankChanges()).toEqual([]);

    const crossing = await player.bet('1');
    expect(crossing).toMatchObject({
      streakMode: 'ranked',
      amount: '0.006000000000000000',
    });
    expect(await player.heldTier()).toBe('bronze');
    expect(await player.reader.getRankName(player.userId)).toBe('Bronze');
  });

  it('announces the first tier once and pays its level-up bonus once', async () => {
    const player = await arrange('100');
    await player.bet('99');
    await player.bet('1');
    await player.bet('10');

    expect(await player.payout.announceRankChanges()).toMatchObject([
      {
        userId: player.userId,
        previousTierId: null,
        tierName: 'Bronze',
        levelUpBonus: '5.000000000000000000',
      },
    ]);
    expect(await player.payout.announceRankChanges()).toEqual([]);
    expect(await player.levelUps()).toEqual([{ key: 'bronze' }]);
    expect(await player.payout.settleLevelUps()).toHaveLength(1);
    expect(await player.payout.settleLevelUps()).toEqual([]);
    expect(await player.grantsHeld()).toHaveLength(1);
  });

  it('pays no periodic bonus to an unranked player who wagered in the period', async () => {
    const player = await arrange('100');
    await player.bet('99');

    expect(await player.payout.payPeriodic('daily', player.tomorrow())).toEqual([]);
    expect(await player.grantsHeld()).toEqual([]);
  });

  it('pays the periodic bonus once the player holds the first tier', async () => {
    const player = await arrange('100');
    await player.bet('100');

    expect(await player.payout.payPeriodic('daily', player.tomorrow())).toHaveLength(1);
  });

  it('refuses a seeded ladder with a negative first threshold', async () => {
    await expect(seedLadder('-1')).rejects.toMatchObject({
      cause: { constraint: 'promo_rank_tier_bounds' },
    });
  });
});

describe('a player who never made a counted bet', () => {
  it.each([
    ['the first tier when it starts at zero', '0', 'Bronze'],
    ['no tier when it starts above zero', '100', null],
  ])('is shown %s', async (_shown, firstThreshold, name) => {
    const { rank, reader, userId } = await arrange(firstThreshold);
    const { tierId, tiers } = await rank.getForPlayer(userId);

    expect(await reader.getRankName(userId)).toBe(name);
    expect(tierId).toBe(name === null ? null : tiers[0]?.id);
  });
});

describe('moving the first threshold', () => {
  it.each([
    ['before', false],
    ['after', true],
  ])(
    'keeps the tier without a late announcement or second bonus when raised from zero %s the sweep',
    async (_when, swept) => {
      const player = await arrange('0');
      await player.bet('10');
      expect(await player.levelUps()).toEqual([{ key: 'bronze' }]);
      if (swept) {
        expect(await player.payout.announceRankChanges()).toEqual([]);
      }

      await player.moveFirstThreshold('100');
      const next = await player.bet('10');

      expect(next).toMatchObject({ streakMode: 'ranked' });
      expect(await player.heldTier()).toBe('bronze');
      expect(await player.reader.getRankName(player.userId)).toBe('Bronze');
      await player.bet('90');
      expect(await player.payout.announceRankChanges()).toEqual([]);
      expect(await player.levelUps()).toEqual([{ key: 'bronze' }]);
    },
  );

  it('announces nothing late for a player ranked at zero before the upgrade', async () => {
    const player = await arrange('0');
    await player.bet('10');
    await testDb.drizzle.db.update(promoPlayerRank).set({ announcedTierId: null });

    await testDb.drizzle.db.execute(sql.raw(await readFile(ZERO_TIER_BACKFILL, 'utf8')));
    await player.moveFirstThreshold('100');

    expect(await player.payout.announceRankChanges()).toEqual([]);
    expect(await player.heldTier()).toBe('bronze');
  });

  it('leaves a due announcement of a tier above zero to the sweep', async () => {
    const player = await arrange('100');
    await player.bet('100');

    await testDb.drizzle.db.execute(sql.raw(await readFile(ZERO_TIER_BACKFILL, 'utf8')));

    expect(await player.payout.announceRankChanges()).toHaveLength(1);
  });

  it('ranks a player on the next bet after the threshold drops below what they wagered', async () => {
    const player = await arrange('100');
    await player.bet('60');
    await player.moveFirstThreshold('50');
    expect(await player.heldTier()).toBeNull();
    expect((await player.rank.getForPlayer(player.userId)).tierId).toBeNull();
    expect(await player.reader.getRankName(player.userId)).toBeNull();

    expect(await player.bet('1')).toMatchObject({ streakMode: 'ranked' });
    expect(await player.heldTier()).toBe('bronze');
    expect(await player.payout.announceRankChanges()).toHaveLength(1);
    expect(await player.levelUps()).toEqual([{ key: 'bronze' }]);
  });
});
