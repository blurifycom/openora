import type { Uuid } from '@openora/core/contracts';
import { type DrizzleTx, moneyScaleBy } from '@openora/core/server';
import { STREAK_CURRENCY } from '../../contract/index.js';
import { priceForPayout } from '../shared/price-for-payout.js';
import type { StreakPayoutDeps } from '../shared/deps.js';
import type { Granted } from './streak.types.js';

export async function grantStreakReward(
  deps: StreakPayoutDeps,
  tx: DrizzleTx,
  {
    userId,
    reward,
    sourceRef,
  }: {
    userId: Uuid;
    reward: {
      amount: string;
      rolloverMultiplier: string;
      claimExpiryDays: number;
      maxBet: string | null;
    };
    sourceRef: string;
  },
): Promise<Granted> {
  if (!deps.grants) {
    throw new Error('BONUS_GRANTS is not bound');
  }
  const currency = (await deps.walletReader.getBalances(userId, tx)).activeCurrency;
  const { amount } = await priceForPayout(tx, deps.rates, reward.amount, STREAK_CURRENCY, currency);
  const maxBet =
    reward.maxBet === null
      ? null
      : (await priceForPayout(tx, deps.rates, reward.maxBet, STREAK_CURRENCY, currency)).amount;
  const outcome = await deps.grants.grant(tx, {
    userId,
    currency,
    amount,
    source: 'streak',
    sourceRef,
    actor: { type: 'system' },
    terms: {
      wageringMultiplier: reward.rolloverMultiplier,
      expiryDays: reward.claimExpiryDays,
      ...(maxBet === null ? {} : { maxBet }),
    },
  });
  if (!outcome.ok) {
    throw new Error(`grant refused: ${outcome.reason}`);
  }
  if (!outcome.created) {
    throw new Error(`streak bonus ${sourceRef} was already granted`);
  }
  return {
    userId,
    grantId: outcome.grantId,
    currency,
    grantedAmount: amount,
    wageringRequired: moneyScaleBy(amount, reward.rolloverMultiplier),
    source: 'streak',
    offerId: null,
  };
}
