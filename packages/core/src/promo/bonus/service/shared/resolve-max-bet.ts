import { moneyScaleBy, moneyMax, moneyMin, moneyCompare } from '@openora/core/server';

type MaxBetTerms = {
  maxBet?: string | null;
  maxBetRate?: string | null;
  maxBetFloor?: string | null;
  maxBetCeiling?: string | null;
};

export function resolveMaxBet(grantedAmount: string, terms: MaxBetTerms): string | null {
  const { maxBetRate, maxBetFloor, maxBetCeiling } = terms;
  if (maxBetRate === null || maxBetRate === undefined) {
    return terms.maxBet ?? null;
  }
  const rated = moneyScaleBy(grantedAmount, maxBetRate);
  const floored =
    maxBetFloor === null || maxBetFloor === undefined ? rated : moneyMax(rated, maxBetFloor);
  return maxBetCeiling === null || maxBetCeiling === undefined
    ? floored
    : moneyMin(floored, maxBetCeiling);
}

export function maxBetTermsIssues(terms: MaxBetTerms): string[] {
  const { maxBet, maxBetRate, maxBetFloor, maxBetCeiling } = terms;
  const bothSet =
    maxBetRate !== null && maxBetRate !== undefined && maxBet !== null && maxBet !== undefined;
  const crossed =
    maxBetFloor !== null &&
    maxBetFloor !== undefined &&
    maxBetCeiling !== null &&
    maxBetCeiling !== undefined &&
    moneyCompare(maxBetFloor, maxBetCeiling) > 0;
  return [
    ...(bothSet ? ['maxBet and maxBetRate are two ways to set the same limit; give one'] : []),
    ...(crossed ? ['maxBetFloor must not exceed maxBetCeiling'] : []),
  ];
}
