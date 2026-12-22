import { sql, asc, eq } from 'drizzle-orm';
import type { WagerTrackingArgs, WagerTrackingWalletCredit } from '@openora/core/contracts';
import { type DrizzleTx, moneyCompare, withAdvisoryXactLocks } from '@openora/core/server';
import { DEFAULT_RANK_PERK_PRODUCTS } from '../../contract/index.js';
import {
  promoRankConfig,
  promoRankChallengeTier,
  promoRankChallengeWager,
  promoRankChallengeClaim,
} from '../../schema/index.js';
import { TIER_COLUMNS } from './tier-columns.js';
import { LADDER_LOCK_KEY } from './ladder-lock-key.js';
import type { RankChallengeDeps } from '../shared/deps.js';
import { claimChallengeTiers } from './claim-challenge-tiers.js';

export async function recordChallengeWager(
  deps: RankChallengeDeps,
  tx: DrizzleTx,
  args: WagerTrackingArgs,
): Promise<WagerTrackingWalletCredit[]> {
  if (moneyCompare(args.realAmount, '0') <= 0) {
    return [];
  }
  const products = promoRankConfig.rankChallengeEligibleProducts;
  const product = args.context.product;
  const challengeCountsProduct = sql`coalesce(
      (select cardinality(${products}) = 0 or ${product} = any(${products})
        from ${promoRankConfig} where ${promoRankConfig.singletonKey} = 'global'),
      ${DEFAULT_RANK_PERK_PRODUCTS.some((p) => p === product)}::boolean
    )`;
  const ladder = await tx
    .select(TIER_COLUMNS)
    .from(promoRankChallengeTier)
    .where(challengeCountsProduct)
    .orderBy(asc(promoRankChallengeTier.position));
  const [lowest] = ladder;
  if (!lowest) {
    return [];
  }
  const currency = await tx
    .select({ currency: promoRankChallengeTier.currency })
    .from(promoRankChallengeTier)
    .where(eq(promoRankChallengeTier.id, lowest.id));
  const ladderCurrency = currency[0]?.currency;
  if (!ladderCurrency) {
    return [];
  }
  const amount =
    args.currency === ladderCurrency
      ? args.realAmount
      : await deps.rates.convert(args.realAmount, args.currency, ladderCurrency, tx);
  if (amount === null) {
    deps.logger.warn(
      { userId: args.userId, from: args.currency, to: ladderCurrency },
      'rank challenge wager skipped - no exchange rate',
    );
    return [];
  }

  const [wager] = await tx
    .insert(promoRankChallengeWager)
    .values({ userId: args.userId, currency: ladderCurrency, lifetimeWagered: amount })
    .onConflictDoUpdate({
      target: promoRankChallengeWager.userId,
      set: {
        lifetimeWagered: sql`${promoRankChallengeWager.lifetimeWagered} + ${amount}::numeric`,
        updatedAt: sql`now()`,
      },
    })
    .returning({ lifetimeWagered: promoRankChallengeWager.lifetimeWagered });
  if (!wager) {
    return [];
  }

  const crossed = ladder.filter(
    (tier) => moneyCompare(tier.wagerThreshold, wager.lifetimeWagered) <= 0,
  );
  if (crossed.length === 0) {
    return [];
  }
  const alreadyClaimed = await tx
    .select({ tierId: promoRankChallengeClaim.tierId })
    .from(promoRankChallengeClaim)
    .where(sql`${promoRankChallengeClaim.tierId} in ${crossed.map((t) => t.id)}`);
  const claimedIds = new Set(alreadyClaimed.map((c) => c.tierId));
  const contestable = crossed.filter((t) => !claimedIds.has(t.id));
  if (contestable.length === 0) {
    return [];
  }

  await withAdvisoryXactLocks(
    tx,
    [LADDER_LOCK_KEY],
    () =>
      claimChallengeTiers(tx, {
        userId: args.userId,
        currency: ladderCurrency,
        lifetimeWagered: wager.lifetimeWagered,
        tierIds: contestable.map((t) => t.id),
      }),
    'shared',
  );
  return [];
}
