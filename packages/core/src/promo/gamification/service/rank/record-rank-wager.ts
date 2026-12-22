import { asc, sql, eq } from 'drizzle-orm';
import type { WagerTrackingArgs, WagerTrackingWalletCredit } from '@openora/core/contracts';
import {
  type DrizzleTx,
  moneyCompare,
  MONEY_ZERO,
  moneyMultiplyDivide,
  houseEdge,
} from '@openora/core/server';
import {
  promoRankConfig,
  promoRankTier,
  promoRankRoundWager,
  promoRankPeriodWager,
  promoPlayerRank,
  promoRankLevelUp,
} from '../../schema/index.js';
import { countsToward } from '../shared/counts-toward.js';
import { RANK_PERIOD_KINDS } from './rank-period-kinds.js';
import { openPeriodKey } from './open-period-key.js';
import type { RankDeps } from '../shared/deps.js';
import { isPositive } from './is-positive.js';
import { tierFor } from './tier-for.js';

export async function recordRankWager(
  deps: RankDeps,
  tx: DrizzleTx,
  args: WagerTrackingArgs,
): Promise<WagerTrackingWalletCredit[]> {
  if (moneyCompare(args.amount, MONEY_ZERO) <= 0) {
    return [];
  }
  const [config] = await tx
    .select({
      eligibleProducts: promoRankConfig.eligibleProducts,
      payoutAnchors: promoRankConfig.payoutAnchors,
    })
    .from(promoRankConfig);
  if (!config) {
    return [];
  }
  const ladder = await tx
    .select({
      id: promoRankTier.id,
      position: promoRankTier.position,
      wagerThreshold: promoRankTier.wagerThreshold,
      levelUpBonus: promoRankTier.levelUpBonus,
      currency: promoRankTier.currency,
    })
    .from(promoRankTier)
    .orderBy(asc(promoRankTier.position));
  const [lowest] = ladder;
  if (!lowest) {
    return [];
  }
  const eligible = countsToward(config.eligibleProducts, args.context.product);
  const amount = !eligible
    ? MONEY_ZERO
    : args.currency === lowest.currency
      ? args.amount
      : await deps.rates.convert(args.amount, args.currency, lowest.currency, tx);
  if (amount === null) {
    deps.logger.warn(
      {
        userId: args.userId,
        from: args.currency,
        to: lowest.currency,
        amount: args.amount,
      },
      'rank wager skipped - no exchange rate',
    );
    return [];
  }

  const wagered =
    deps.progressBasis === 'total'
      ? amount
      : moneyMultiplyDivide(amount, args.realAmount, args.amount);

  const nativeMargin = eligible ? houseEdge(args.realAmount, args.context.rtp) : MONEY_ZERO;
  const margin =
    args.currency === lowest.currency
      ? nativeMargin
      : moneyMultiplyDivide(amount, nativeMargin, args.amount);
  const ladderStake =
    !eligible || deps.periodicBasis !== 'margin'
      ? MONEY_ZERO
      : args.currency === lowest.currency
        ? args.realAmount
        : moneyMultiplyDivide(amount, args.realAmount, args.amount);

  if (args.round && isPositive(args.realAmount)) {
    await tx
      .insert(promoRankRoundWager)
      .values({
        userId: args.userId,
        ...args.round,
        currency: args.currency,
        ladderCurrency: lowest.currency,
        stake: args.realAmount,
        margin,
        ladderStake,
      })
      .onConflictDoUpdate({
        target: [
          promoRankRoundWager.userId,
          promoRankRoundWager.providerName,
          promoRankRoundWager.currency,
          promoRankRoundWager.externalRoundId,
          promoRankRoundWager.ladderCurrency,
        ],
        set: {
          stake: sql`${promoRankRoundWager.stake} + ${args.realAmount}::numeric`,
          margin: sql`${promoRankRoundWager.margin} + ${margin}::numeric`,
          ladderStake: sql`${promoRankRoundWager.ladderStake} + ${ladderStake}::numeric`,
        },
      });
  }
  if (!eligible) {
    return [];
  }

  await tx
    .insert(promoRankPeriodWager)
    .values(
      RANK_PERIOD_KINDS.map((kind) => ({
        userId: args.userId,
        kind,
        periodKey: openPeriodKey(kind, new Date(), config.payoutAnchors),
        currency: lowest.currency,
        wagered,
        margin,
        staked: true,
      })),
    )
    .onConflictDoUpdate({
      target: [
        promoRankPeriodWager.userId,
        promoRankPeriodWager.kind,
        promoRankPeriodWager.periodKey,
      ],
      set: {
        wagered: sql`${promoRankPeriodWager.wagered} + ${wagered}::numeric`,
        margin: sql`${promoRankPeriodWager.margin} + ${margin}::numeric`,
        staked: true,
        updatedAt: sql`now()`,
      },
    });

  const [rank] = await tx
    .insert(promoPlayerRank)
    .values({
      userId: args.userId,
      currency: lowest.currency,
      lifetimeWagered: wagered,
      lastWageredAt: sql`now()`,
    })
    .onConflictDoUpdate({
      target: promoPlayerRank.userId,
      set: {
        lifetimeWagered: sql`${promoPlayerRank.lifetimeWagered} + ${wagered}::numeric`,
        lastWageredAt: sql`now()`,
        updatedAt: sql`now()`,
      },
    })
    .returning({
      lifetimeWagered: promoPlayerRank.lifetimeWagered,
      tierId: promoPlayerRank.tierId,
    });
  const reached = rank && tierFor(ladder, rank.lifetimeWagered);
  const current = ladder.find((tier) => tier.id === rank?.tierId);
  if (!reached || (current && reached.position <= current.position)) {
    return [];
  }
  await tx
    .update(promoPlayerRank)
    .set({ tierId: reached.id })
    .where(eq(promoPlayerRank.userId, args.userId));

  const earned = ladder.flatMap((tier) =>
    tier.position > (current?.position ?? -1) &&
    tier.position <= reached.position &&
    tier.levelUpBonus !== null
      ? [
          {
            userId: args.userId,
            tierId: tier.id,
            currency: lowest.currency,
            amount: tier.levelUpBonus,
          },
        ]
      : [],
  );
  if (earned.length > 0) {
    await tx.insert(promoRankLevelUp).values(earned).onConflictDoNothing();
  }

  await deps.audit.recordInTransaction(tx, {
    actorType: 'system',
    action: 'promo.rank.changed',
    resourceType: 'promo_player_rank',
    resourceId: args.userId,
    before: { tierId: current?.id ?? null },
    after: { tierId: reached.id },
  });
  return [];
}
