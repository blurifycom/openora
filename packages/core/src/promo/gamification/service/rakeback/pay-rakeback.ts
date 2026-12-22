import {
  type WagerTrackingArgs,
  type WalletProviderRef,
  type WalletCommands,
  type WagerTrackingWalletCredit,
  isUsableRtp,
} from '@openora/core/contracts';
import { type DrizzleTx, moneyCompare, MONEY_ZERO } from '@openora/core/server';
import {
  promoRakebackAccrual,
  promoPlayerRank,
  promoRankConfig,
  promoRankTier,
  promoStreakConfig,
  promoPlayerStreak,
} from '../../schema/index.js';
import type { RakebackDeps, RakebackRate } from './rakeback.types.js';
import { rakebackBase } from './rakeback-base.js';
import { rankedRakeback } from './ranked-rakeback.js';
import { streakRecord } from './streak-record.js';
import { unrankedRakeback } from './unranked-rakeback.js';
import { eq } from 'drizzle-orm';
import { countsToward } from '../shared/counts-toward.js';
import { upliftWithinEdge } from './uplift-within-edge.js';
import type { StreakRate } from '../shared/shared.types.js';
import { isStreakLive } from '../shared/is-streak-live.js';
import { activeRakebackRate } from '../shared/active-rakeback-rate.js';

async function findStreakRakebackRate(
  tx: DrizzleTx,
  args: Pick<WagerTrackingArgs, 'userId' | 'context'>,
): Promise<StreakRate | null> {
  const [config] = await tx
    .select({
      enabled: promoStreakConfig.enabled,
      rakebackMilestones: promoStreakConfig.rakebackMilestones,
      eligibleProducts: promoStreakConfig.eligibleProducts,
    })
    .from(promoStreakConfig);
  if (
    !config?.enabled ||
    config.rakebackMilestones.length === 0 ||
    !countsToward(config.eligibleProducts, args.context.product)
  ) {
    return null;
  }
  const [streak] = await tx
    .select({
      current: promoPlayerStreak.current,
      lastQualifyingDay: promoPlayerStreak.lastQualifyingDay,
    })
    .from(promoPlayerStreak)
    .where(eq(promoPlayerStreak.userId, args.userId));
  if (!streak || !isStreakLive(streak.lastQualifyingDay, new Date())) {
    return null;
  }
  return activeRakebackRate(config.rakebackMilestones, streak.current);
}

async function findRakebackRate(
  deps: RakebackDeps,
  tx: DrizzleTx,
  args: Pick<WagerTrackingArgs, 'userId' | 'context'>,
): Promise<RakebackRate | null> {
  const [rank] = await tx
    .select({ tierId: promoPlayerRank.tierId })
    .from(promoPlayerRank)
    .where(eq(promoPlayerRank.userId, args.userId));
  const streak = await findStreakRakebackRate(tx, args);
  if (!rank?.tierId) {
    return streak ? { mode: 'unranked', ratePercent: streak.unrankedRatePercent } : null;
  }
  const [config] = await tx
    .select({
      eligibleProducts: promoRankConfig.eligibleProducts,
      rakebackEligibleProducts: promoRankConfig.rakebackEligibleProducts,
    })
    .from(promoRankConfig);
  if (
    !config ||
    !countsToward(config.eligibleProducts, args.context.product) ||
    !countsToward(config.rakebackEligibleProducts, args.context.product)
  ) {
    return null;
  }
  const [tier] = await tx
    .select({
      rakebackPercent: promoRankTier.rakebackPercent,
      dailyBonusPercent: promoRankTier.dailyBonusPercent,
      weeklyBonusPercent: promoRankTier.weeklyBonusPercent,
      monthlyBonusPercent: promoRankTier.monthlyBonusPercent,
    })
    .from(promoRankTier)
    .where(eq(promoRankTier.id, rank.tierId));
  if (!tier) {
    return null;
  }
  const uplift = streak?.rankedUpliftPercent ?? MONEY_ZERO;
  return {
    mode: 'ranked',
    ratePercent: tier.rakebackPercent,
    upliftPercent:
      deps.settings.basis === 'margin'
        ? upliftWithinEdge(tier, uplift, deps.periodicBasis)
        : uplift,
  };
}

type RakebackArgs = Pick<
  WagerTrackingArgs,
  'userId' | 'currency' | 'realAmount' | 'context' | 'round'
>;

function priceAccrual(deps: RakebackDeps, args: RakebackArgs, rate: RakebackRate) {
  const rtp = args.context.rtp;
  if ((rate.mode === 'unranked' || deps.settings.basis === 'margin') && !isUsableRtp(rtp)) {
    deps.logger.warn(
      {
        userId: args.userId,
        provider: args.context.provider,
        gameId: args.context.gameId ?? null,
        rtp: rtp ?? null,
      },
      rate.mode === 'unranked'
        ? 'streak rakeback skipped: bet has no usable rtp'
        : 'margin rakeback skipped: bet has no usable rtp',
    );
    return null;
  }
  const rakeback =
    rate.mode === 'unranked'
      ? unrankedRakeback({ realAmount: args.realAmount, rtp, ratePercent: rate.ratePercent })
      : rankedRakeback({
          base: rakebackBase(args.realAmount, deps.settings.basis, rtp),
          ratePercent: rate.ratePercent,
          upliftPercent: rate.upliftPercent,
        });
  if (moneyCompare(rakeback, MONEY_ZERO) <= 0) {
    return null;
  }
  return {
    userId: args.userId,
    currency: args.currency,
    amount: rakeback,
    stake: args.realAmount,
    basis: rate.mode === 'unranked' ? 'margin' : deps.settings.basis,
    rtp: rate.mode === 'unranked' || deps.settings.basis === 'margin' ? (rtp ?? null) : null,
    ratePercent: rate.mode === 'unranked' ? MONEY_ZERO : rate.ratePercent,
    boostPercent: MONEY_ZERO,
    ...streakRecord(rate),
    gameId: args.context.gameId ?? null,
    providerGameKey: args.context.providerGameKey ?? null,
    providerName: args.round?.providerName ?? args.context.provider,
    externalRoundId: args.round?.externalRoundId ?? null,
  } satisfies typeof promoRakebackAccrual.$inferInsert;
}

async function creditRakeback(
  deps: RakebackDeps,
  tx: DrizzleTx,
  accrual: NonNullable<ReturnType<typeof priceAccrual>>,
  { wallet, providerRef }: { wallet: WalletCommands; providerRef: WalletProviderRef | undefined },
): Promise<WagerTrackingWalletCredit[]> {
  const { userId, amount, currency } = accrual;
  const outcome = await wallet.credit(tx, {
    userId,
    amount,
    currency,
    type: 'cashback',
    ...(providerRef ? { providerRef } : {}),
  });
  if (!outcome.ok) {
    deps.logger.warn({ userId, reason: outcome.reason }, 'rakeback credit failed');
    return [];
  }
  if (providerRef) {
    await tx
      .insert(promoRakebackAccrual)
      .values({ ...accrual, status: 'claimed', settledAt: new Date() });
  }
  return outcome.moved ? [{ transactionId: outcome.transactionId, amount, currency }] : [];
}

export async function payRakeback(
  deps: RakebackDeps,
  tx: DrizzleTx,
  args: RakebackArgs,
  providerRef: WalletProviderRef | undefined,
): Promise<WagerTrackingWalletCredit[]> {
  if (moneyCompare(args.realAmount, MONEY_ZERO) <= 0) {
    return [];
  }
  const wallet = deps.getWallet();
  if (deps.settings.payout === 'instant' && !wallet) {
    return [];
  }
  const rate = await findRakebackRate(deps, tx, args);
  if (!rate) {
    return [];
  }
  const accrual = priceAccrual(deps, args, rate);
  if (!accrual) {
    return [];
  }
  if (deps.settings.payout === 'claim') {
    await tx.insert(promoRakebackAccrual).values(accrual);
    return [];
  }
  if (!wallet) {
    return [];
  }
  return creditRakeback(deps, tx, accrual, { wallet, providerRef });
}
