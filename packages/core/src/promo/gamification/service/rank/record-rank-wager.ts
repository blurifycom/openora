import { asc, sql, eq } from 'drizzle-orm';
import type { Uuid, WagerTrackingArgs, WagerTrackingWalletCredit } from '@openora/core/contracts';
import {
  moneyIsPositive,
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
import type { RankDeps } from './rank.types.js';
import { tierFor } from './tier-for.js';

async function readRankSetup(tx: DrizzleTx) {
  const [config] = await tx
    .select({
      eligibleProducts: promoRankConfig.eligibleProducts,
      payoutAnchors: promoRankConfig.payoutAnchors,
    })
    .from(promoRankConfig);
  if (!config) {
    return null;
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
  return lowest ? { config, ladder, lowest } : null;
}

type RankSetup = NonNullable<Awaited<ReturnType<typeof readRankSetup>>>;

async function priceRankWager(
  deps: RankDeps,
  tx: DrizzleTx,
  args: WagerTrackingArgs,
  { config, lowest }: RankSetup,
) {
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
    return null;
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
  return { eligible, wagered, margin, ladderStake };
}

type PricedRankWager = NonNullable<Awaited<ReturnType<typeof priceRankWager>>>;

async function addRankRoundWager(
  tx: DrizzleTx,
  args: WagerTrackingArgs,
  ladderCurrency: string,
  { margin, ladderStake }: PricedRankWager,
) {
  if (!args.round || !moneyIsPositive(args.realAmount)) {
    return;
  }
  await tx
    .insert(promoRankRoundWager)
    .values({
      userId: args.userId,
      ...args.round,
      currency: args.currency,
      ladderCurrency,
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

async function addRankPeriodWagers(
  tx: DrizzleTx,
  userId: Uuid,
  { config, lowest }: RankSetup,
  { wagered, margin }: PricedRankWager,
) {
  await tx
    .insert(promoRankPeriodWager)
    .values(
      RANK_PERIOD_KINDS.map((kind) => ({
        userId,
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
}

async function addLifetimeWagered(tx: DrizzleTx, userId: Uuid, currency: string, wagered: string) {
  const [rank] = await tx
    .insert(promoPlayerRank)
    .values({ userId, currency, lifetimeWagered: wagered, lastWageredAt: sql`now()` })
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
  return rank;
}

async function raiseRankTier(
  { audit }: RankDeps,
  tx: DrizzleTx,
  { userId, rank }: { userId: Uuid; rank: Awaited<ReturnType<typeof addLifetimeWagered>> },
  { ladder, lowest }: RankSetup,
) {
  const reached = rank && tierFor(ladder, rank.lifetimeWagered);
  const current = ladder.find((tier) => tier.id === rank?.tierId);
  if (!reached || (current && reached.position <= current.position)) {
    return;
  }
  await tx
    .update(promoPlayerRank)
    .set({ tierId: reached.id })
    .where(eq(promoPlayerRank.userId, userId));

  const earned = ladder.flatMap((tier) =>
    tier.position > (current?.position ?? -1) &&
    tier.position <= reached.position &&
    tier.levelUpBonus !== null
      ? [{ userId, tierId: tier.id, currency: lowest.currency, amount: tier.levelUpBonus }]
      : [],
  );
  if (earned.length > 0) {
    await tx.insert(promoRankLevelUp).values(earned).onConflictDoNothing();
  }

  await audit.recordInTransaction(tx, {
    actorType: 'system',
    action: 'promo.rank.changed',
    resourceType: 'promo_player_rank',
    resourceId: userId,
    before: { tierId: current?.id ?? null },
    after: { tierId: reached.id },
  });
}

export async function recordRankWager(
  deps: RankDeps,
  tx: DrizzleTx,
  args: WagerTrackingArgs,
): Promise<WagerTrackingWalletCredit[]> {
  if (moneyCompare(args.amount, MONEY_ZERO) <= 0) {
    return [];
  }
  const setup = await readRankSetup(tx);
  if (!setup) {
    return [];
  }
  const priced = await priceRankWager(deps, tx, args, setup);
  if (!priced) {
    return [];
  }
  await addRankRoundWager(tx, args, setup.lowest.currency, priced);
  if (!priced.eligible) {
    return [];
  }
  await addRankPeriodWagers(tx, args.userId, setup, priced);
  const rank = await addLifetimeWagered(tx, args.userId, setup.lowest.currency, priced.wagered);
  await raiseRankTier(deps, tx, { userId: args.userId, rank }, setup);
  return [];
}
