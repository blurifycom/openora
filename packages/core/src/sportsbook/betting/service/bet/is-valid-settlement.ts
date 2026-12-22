import type { SportsbookBetResult, SportsbookBetLeg } from '@openora/core/contracts';
import {
  moneyEquals,
  isPositiveMoney,
  moneyCompare,
  moneyFloorToScale,
  moneyMin,
  moneyMax,
} from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import type { ConfirmArgs } from './bet.types.js';
import { oddsDirection } from './times-decimal.js';
import { legIdentity } from './request-fingerprint.js';

export function isValidSettlement(
  bet: Pick<SportsbookBetRow, 'cashStake' | 'voidPayout' | 'maxLossRefund' | 'currencyDecimals'>,
  result: SportsbookBetResult,
  payout: string,
): boolean {
  return (
    fitsDecimals(payout, bet.currencyDecimals) &&
    (result !== 'void' ||
      moneyEquals(payout, bet.voidPayout) ||
      (!isPositiveMoney(bet.cashStake) && !isPositiveMoney(payout))) &&
    (result !== 'lost' || moneyCompare(payout, bet.maxLossRefund) <= 0)
  );
}

export function isValidPotentialPayout(
  payout: string,
  cashStake: string,
  decimals: number,
): boolean {
  return fitsDecimals(payout, decimals) && moneyCompare(payout, cashStake) >= 0;
}

export function isValidPromotionPotential(
  amount: string,
  payout: string,
  decimals: number,
): boolean {
  return fitsDecimals(amount, decimals) && moneyCompare(amount, payout) <= 0;
}

export function isValidPromotionAmount(
  bet: Pick<
    SportsbookBetRow,
    'cashStake' | 'promotionType' | 'promotionPotential' | 'maxLossRefund' | 'currencyDecimals'
  >,
  result: SportsbookBetResult,
  payout: string,
  promotionAmount: string,
): boolean {
  return (
    fitsDecimals(promotionAmount, bet.currencyDecimals) &&
    (bet.promotionType !== null || !isPositiveMoney(promotionAmount)) &&
    (isPositiveMoney(bet.cashStake)
      ? moneyCompare(promotionAmount, cashPromotionCeiling(bet, result, payout)) <= 0
      : moneyEquals(promotionAmount, payout))
  );
}

export function fitsDecimals(amount: string, decimals: number): boolean {
  return moneyEquals(moneyFloorToScale(amount, decimals), amount);
}

export function defaultPromotionAmount(
  bet: Pick<SportsbookBetRow, 'cashStake' | 'promotionPotential' | 'maxLossRefund'>,
  result: SportsbookBetResult,
  payout: string,
): string {
  if (!isPositiveMoney(bet.cashStake) || result === 'lost') {
    return payout;
  }
  return result === 'half_lost' ? '0' : cashPromotionCeiling(bet, result, payout);
}

export function cashPromotionCeiling(
  bet: Pick<SportsbookBetRow, 'promotionPotential' | 'maxLossRefund'>,
  result: SportsbookBetResult,
  payout: string,
): string {
  const boost = bet.promotionPotential ?? '0';
  switch (result) {
    case 'void':
      return '0';
    case 'lost':
      return moneyMin(bet.maxLossRefund, payout);
    case 'half_lost':
      return moneyMin(moneyMax(bet.maxLossRefund, boost), payout);
    default:
      return moneyMin(boost, payout);
  }
}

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
