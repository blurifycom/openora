import {
  type WagerTrackingArgs,
  type WalletProviderRef,
  type WagerTrackingWalletCredit,
  isUsableRtp,
} from '@openora/core/contracts';
import { type DrizzleTx, moneyCompare, MONEY_ZERO } from '@openora/core/server';
import { promoRakebackAccrual } from '../../schema/index.js';
import type { RakebackDeps } from '../shared/deps.js';
import { findRakebackRate } from './find-rakeback-rate.js';
import { rakebackBase } from './rakeback-base.js';
import { rankedRakeback } from './ranked-rakeback.js';
import { streakRecord } from './streak-record.js';
import { unrankedRakeback } from './unranked-rakeback.js';

export async function payRakeback(
  deps: RakebackDeps,
  tx: DrizzleTx,
  args: Pick<WagerTrackingArgs, 'userId' | 'currency' | 'realAmount' | 'context' | 'round'>,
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
    return [];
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
    return [];
  }
  const accrual = {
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
  if (deps.settings.payout === 'claim') {
    await tx.insert(promoRakebackAccrual).values(accrual);
    return [];
  }
  if (!wallet) {
    return [];
  }
  const outcome = await wallet.credit(tx, {
    userId: args.userId,
    amount: rakeback,
    currency: args.currency,
    type: 'cashback',
    ...(providerRef ? { providerRef } : {}),
  });
  if (!outcome.ok) {
    deps.logger.warn({ userId: args.userId, reason: outcome.reason }, 'rakeback credit failed');
    return [];
  }
  if (providerRef) {
    await tx
      .insert(promoRakebackAccrual)
      .values({ ...accrual, status: 'claimed', settledAt: new Date() });
  }
  return outcome.moved
    ? [{ transactionId: outcome.transactionId, amount: rakeback, currency: args.currency }]
    : [];
}
