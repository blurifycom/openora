import type { RankDeps, RankPayoutDeps } from '../service/rank/rank.types.js';
import { randomUUID } from 'node:crypto';
import type { WagerTrackingArgs } from '@openora/core/contracts';
import { auditOutbox, findOneOrThrow } from '@openora/core/server';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exchangeRateQuote } from '@openora/core/fx/schema/exchange-rate';
import { seedCasinoRound } from '../../../testing/casino-ledger-harness.js';
import { rewardDependencies } from '../../../testing/gamification-reward-harness.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { seedPlayerWithUser } from '../../../testing/seed-player.js';
import { wallet } from '@openora/core/wallet/schema';
import { seedDefaultWeightProfile } from '@openora/core/promo/seed/bonus';
import { promoGrant, promoGrantEntry } from '@openora/core/promo/schema/bonus';
import {
  promoPlayerRank,
  promoRankConfig,
  promoRankLevelUp,
  promoRankTier,
  promoStreakConfig,
  promoStreakDailyWager,
  promoStreakMilestoneGrant,
} from '../schema/index.js';
import { settleLevelUps } from '../service/rank/settle-level-ups.js';
import { recordRankWager } from '../service/rank/record-rank-wager.js';
import { reverseRankWager } from '../service/rank/reverse-rank-wager.js';
import { claimStreakMilestone } from '../service/streak/claim-streak-milestone.js';
import { recordStreakWager } from '../service/streak/record-streak-wager.js';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await createTestDb();
  await seedDefaultWeightProfile(testDb.drizzle.db);
});

afterAll(async () => testDb?.drop());

const wager = (
  userId: string,
  amount: string,
  product: WagerTrackingArgs['context']['product'] = 'casino',
  realAmount = amount,
) =>
  ({
    userId,
    currency: 'USD',
    amount,
    realAmount,
    weightedAmount: amount,
    context: { product, provider: 'test', rtp: '0.96' },
    round: { providerName: 'test', externalRoundId: randomUUID() },
  }) satisfies WagerTrackingArgs;

const grantsFor = (userId: string) =>
  testDb.drizzle.db.select().from(promoGrant).where(eq(promoGrant.userId, userId));

const grantEntries = (userId: string) =>
  testDb.drizzle.db
    .select()
    .from(promoGrantEntry)
    .where(and(eq(promoGrantEntry.userId, userId), eq(promoGrantEntry.type, 'grant')));

const auditEntries = (action: string, resourceId: string) =>
  testDb.drizzle.db
    .select()
    .from(auditOutbox)
    .where(
      and(
        sql`${auditOutbox.entry}->>'action' = ${action}`,
        sql`${auditOutbox.entry}->>'resourceId' = ${resourceId}`,
      ),
    );

describe('gamification rewards', () => {
  it('ignores bonus-funded and excluded PvP stakes, then retries a milestone in wallet currency and pays once', async () => {
    const deps = rewardDependencies(testDb);
    const { db } = deps.drizzle;
    const { account } = await seedPlayerWithUser(testDb);
    const userId = account.id;
    const walletCurrency = 'EUR';
    await db.insert(wallet).values({ userId, currency: walletCurrency });
    await db.insert(promoStreakConfig).values({
      enabled: true,
      dailyMinWager: '3',
      eligibleProducts: ['casino'],
      fixedRewards: [{ day: 1, amount: '15', rolloverMultiplier: '2', claimExpiryDays: 7 }],
    });
    const streak = deps;
    const payout = deps;
    const record = (args: WagerTrackingArgs) =>
      db.transaction((tx) => recordStreakWager(streak, tx, args));
    const milestones = () =>
      db
        .select()
        .from(promoStreakMilestoneGrant)
        .where(eq(promoStreakMilestoneGrant.userId, userId));

    await record(wager(userId, '3', 'casino', '0'));
    await record(wager(userId, '3', 'pvp'));
    expect(
      await db.select().from(promoStreakDailyWager).where(eq(promoStreakDailyWager.userId, userId)),
    ).toEqual([]);
    expect(await milestones()).toEqual([]);

    await record(wager(userId, '3'));
    const { id } = findOneOrThrow(await milestones(), new Error('Missing milestone'));
    await expect(claimStreakMilestone(payout, userId, id)).rejects.toMatchObject({
      name: 'PayoutRateUnavailableError',
    });
    expect(await milestones()).toMatchObject([{ id, outcome: null, settledAt: null }]);
    expect(await grantsFor(userId)).toEqual([]);
    expect(await auditEntries('promo.streak.milestone.claimed', id)).toEqual([]);

    await db.insert(exchangeRateQuote).values({
      baseCurrency: walletCurrency,
      quoteCurrency: 'USD',
      rate: '2',
      providerAsOf: new Date(),
    });
    const attempts = await Promise.allSettled([
      claimStreakMilestone(payout, userId, id),
      claimStreakMilestone(payout, userId, id),
    ]);
    expect(attempts.filter(({ status }) => status === 'fulfilled')).toMatchObject([
      { value: { outcome: 'granted' } },
    ]);
    expect(attempts.filter(({ status }) => status === 'rejected')).toMatchObject([
      { reason: { name: 'StreakMilestoneNotFoundError' } },
    ]);
    expect(await milestones()).toMatchObject([{ id, outcome: 'granted' }]);
    expect(await grantsFor(userId)).toMatchObject([
      {
        source: 'streak',
        currency: walletCurrency,
        grantedAmount: '7.500000000000000000',
        wageringRequired: '15.000000000000000000',
      },
    ]);
    expect(await grantEntries(userId)).toMatchObject([
      { currency: walletCurrency, bonusAmount: '7.500000000000000000' },
    ]);
    expect(await auditEntries('promo.streak.milestone.claimed', id)).toHaveLength(1);
  });

  it('pays one level-up bonus after parallel threshold-crossing wagers and keeps the rank after reversal', async () => {
    const { drizzle, rates, audit, events, logger, grants, ledgerEligibility, walletReader } =
      rewardDependencies(testDb);
    const { db } = drizzle;
    const {
      base: { userId },
    } = await seedCasinoRound(testDb, '50');
    const tier = findOneOrThrow(
      await db
        .insert(promoRankTier)
        .values({
          key: randomUUID(),
          name: 'Higher',
          position: 1,
          currency: 'USD',
          wagerThreshold: '10',
          rakebackPercent: '0',
          levelUpBonus: '5',
        })
        .returning(),
      new Error('Missing higher tier'),
    );
    const starting = findOneOrThrow(
      await db
        .insert(promoRankTier)
        .values({
          key: randomUUID(),
          name: 'Starting',
          position: 0,
          currency: 'USD',
          wagerThreshold: '0',
          rakebackPercent: '0',
        })
        .returning(),
      new Error('Missing starting tier'),
    );
    await db.insert(promoRankConfig).values({
      eligibleProducts: ['casino'],
      rewards: { levelUp: { wageringMultiplier: '2', expiryDays: 7 } },
    });
    const rank: RankDeps = {
      drizzle,
      rates,
      audit,
      logger,
      periodicBasis: 'flat',
      progressBasis: 'total',
    };
    const payout: RankPayoutDeps = {
      drizzle,
      grants,
      eligibility: ledgerEligibility,
      rates,
      wallet: walletReader,
      events,
      logger,
      periodicBasis: 'flat',
    };
    const record = (args: WagerTrackingArgs) =>
      db.transaction((tx) => recordRankWager(rank, tx, args));
    const rankRows = () =>
      db.select().from(promoPlayerRank).where(eq(promoPlayerRank.userId, userId));
    const levelUps = () =>
      db.select().from(promoRankLevelUp).where(eq(promoRankLevelUp.userId, userId));

    const initial = wager(userId, '9');
    await record(initial);
    expect(await rankRows()).toMatchObject([
      { tierId: starting.id, lifetimeWagered: '9.000000000000000000' },
    ]);
    expect(await levelUps()).toEqual([]);
    const crossing = [wager(userId, '2'), wager(userId, '2')];
    await Promise.all(crossing.map(record));
    expect(await rankRows()).toMatchObject([
      { tierId: tier.id, lifetimeWagered: '13.000000000000000000' },
    ]);
    expect(await levelUps()).toMatchObject([{ tierId: tier.id, settledAt: null }]);

    await db.transaction((tx) =>
      reverseRankWager(tx, {
        userId,
        currency: initial.currency,
        round: initial.round,
        realAmount: initial.realAmount,
      }),
    );
    expect(await rankRows()).toMatchObject([
      { tierId: tier.id, lifetimeWagered: '13.000000000000000000' },
    ]);

    const runs = await Promise.all([settleLevelUps(payout), settleLevelUps(payout)]);
    const granted = findOneOrThrow(runs.flat(), new Error('Missing level-up payment'));
    expect(runs.flat()).toHaveLength(1);
    expect(await settleLevelUps(payout)).toEqual([]);
    expect(await levelUps()).toMatchObject([
      { tierId: tier.id, outcome: 'granted', grantId: granted.grantId },
    ]);
    expect(await grantsFor(userId)).toMatchObject([
      { id: granted.grantId, source: 'rank', grantedAmount: '5.000000000000000000' },
    ]);
    expect(await grantEntries(userId)).toMatchObject([
      { grantId: granted.grantId, bonusAmount: '5.000000000000000000' },
    ]);
    expect(await auditEntries('promo.bonus.granted', granted.grantId)).toHaveLength(1);
  });
});
