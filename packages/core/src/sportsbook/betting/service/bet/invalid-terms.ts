import type { SportsbookBetLeg } from '@openora/core/contracts';
import { moneyCompare, moneyEquals } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import type { ConfirmArgs } from './bet.types.js';
import { isValidPotentialPayout, isValidPromotionPotential } from './is-valid-potential-payout.js';
import { oddsDirection } from './odds-direction.js';
import { legIdentity } from './request-fingerprint.js';

export function invalidTerms(
  bet: Pick<
    SportsbookBetRow,
    | 'cashStake'
    | 'potentialPayout'
    | 'currencyDecimals'
    | 'legs'
    | 'promotionType'
    | 'promotionPotential'
  >,
  {
    potentialPayout,
    legs,
    promotionPotential,
  }: Pick<ConfirmArgs, 'potentialPayout' | 'legs' | 'promotionPotential'>,
): string[] {
  if (potentialPayout === undefined && legs === undefined) {
    return promotionPotential === undefined ? [] : ['promotionPotential'];
  }
  if (potentialPayout === undefined || legs === undefined) {
    return [potentialPayout === undefined ? 'potentialPayout' : 'legs'];
  }
  const shape = (of: SportsbookBetLeg[]) =>
    JSON.stringify(of.map((leg) => [legIdentity(leg), (leg.odds ?? null) === null]));
  const sameLegs = shape(legs) === shape(bet.legs);
  const payoutMove = moneyCompare(potentialPayout, bet.potentialPayout);
  const direction = oddsDirection(bet.legs, legs);
  const oddsTextChanged = bet.legs.some((leg, i) => (leg.odds ?? null) !== (legs[i]?.odds ?? null));
  const payoutFollowsOdds =
    direction === null ? oddsTextChanged || payoutMove === 0 : payoutMove === direction;
  const oddsMoved = direction === null ? oddsTextChanged : direction !== 0;
  const fields: string[] = [];
  if (
    !isValidPotentialPayout(potentialPayout, bet.cashStake, bet.currencyDecimals) ||
    (sameLegs && !payoutFollowsOdds)
  ) {
    fields.push('potentialPayout');
  }
  if (!sameLegs) {
    fields.push('legs');
  }
  const promotionPart = promotionPotential ?? bet.promotionPotential;
  if (
    (promotionPotential !== undefined &&
      (bet.promotionType === null ||
        (sameLegs &&
          !oddsMoved &&
          (bet.promotionPotential === null ||
            !moneyEquals(promotionPotential, bet.promotionPotential))))) ||
    (promotionPart !== null &&
      !isValidPromotionPotential(promotionPart, potentialPayout, bet.currencyDecimals))
  ) {
    fields.push('promotionPotential');
  }
  return fields;
}
