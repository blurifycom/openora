import type { Uuid } from '@openora/core/contracts';
import { type DrizzleTx, moneyScaleBy } from '@openora/core/server';
import type { RankRewardTerms } from '../../schema/index.js';
import type { RankPayoutDeps } from '../shared/deps.js';
import { convertCap } from './convert-cap.js';
import { convertToPayoutCurrency } from './convert-to-payout-currency.js';
import { GrantRefusedError } from './rank.errors.js';
import type { PayoutSettings, Granted } from './rank.types.js';

export async function grantRankReward(
  deps: RankPayoutDeps,
  tx: DrizzleTx,
  owed: { userId: Uuid; currency: string; amount: string },
  sourceRef: string,
  terms: RankRewardTerms,
  payout: PayoutSettings,
): Promise<Granted | null> {
  if (!deps.grants) {
    throw new Error('BONUS_GRANTS is not bound');
  }
  const paid = await convertToPayoutCurrency(deps, tx, owed, payout);
  const maxBet = await convertCap(deps, tx, terms.maxBet, owed.currency, paid.currency);
  const outcome = await deps.grants.grant(tx, {
    userId: owed.userId,
    currency: paid.currency,
    amount: paid.amount,
    source: 'rank',
    sourceRef,
    actor: { type: 'system' },
    terms: {
      wageringMultiplier: terms.wageringMultiplier,
      expiryDays: terms.expiryDays,
      ...(maxBet === null || maxBet === undefined ? {} : { maxBet }),
      ...(terms.maxWinMultiplier === null || terms.maxWinMultiplier === undefined
        ? {}
        : { maxWinMultiplier: terms.maxWinMultiplier }),
    },
  });
  if (!outcome.ok) {
    throw new GrantRefusedError(outcome.reason);
  }
  if (!outcome.created) {
    return null;
  }
  return {
    userId: owed.userId,
    grantId: outcome.grantId,
    currency: paid.currency,
    grantedAmount: paid.amount,
    wageringRequired: moneyScaleBy(paid.amount, terms.wageringMultiplier),
    source: 'rank',
    offerId: null,
  };
}
