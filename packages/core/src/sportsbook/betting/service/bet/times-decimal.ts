import { isPositiveMoney } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import type { SportsbookBetLeg } from '@openora/core/contracts';

const DECIMAL_ODDS = /^\d+(?:\.\d+)?$/;

type Exact = { digits: bigint; scale: number };

const EXACT_ONE: Exact = { digits: 1n, scale: 0 };

export function timesDecimal(product: Exact, decimal: string): Exact {
  const [whole, fraction = ''] = decimal.split('.');
  return {
    digits: product.digits * BigInt(`${whole}${fraction}`),
    scale: product.scale + fraction.length,
  };
}

export function compareExact(a: Exact, b: Exact): number {
  const scale = Math.max(a.scale, b.scale);
  const left = a.digits * 10n ** BigInt(scale - a.scale);
  const right = b.digits * 10n ** BigInt(scale - b.scale);
  return left === right ? 0 : left > right ? 1 : -1;
}

export function isUnusualPromotionPayout(
  bet: Pick<SportsbookBetRow, 'cashStake' | 'stake' | 'legs'>,
  payout: string,
): boolean {
  const odds = bet.legs.map((leg) => leg.odds);
  if (
    isPositiveMoney(bet.cashStake) ||
    odds.length === 0 ||
    !odds.every((o): o is string => o !== undefined && DECIMAL_ODDS.test(o))
  ) {
    return false;
  }
  const ceiling = odds.reduce(timesDecimal, timesDecimal(EXACT_ONE, bet.stake));
  return compareExact(timesDecimal(EXACT_ONE, payout), ceiling) > 0;
}

export function oddsDirection(
  reserved: SportsbookBetLeg[],
  accepted: SportsbookBetLeg[],
): number | null {
  const moves = reserved.flatMap((leg, i) => {
    const was = leg.odds ?? null;
    const now = accepted[i]?.odds ?? null;
    return was === null || now === null ? [] : [{ was, now }];
  });
  if (moves.some(({ was, now }) => !DECIMAL_ODDS.test(was) || !DECIMAL_ODDS.test(now))) {
    return null;
  }
  return compareExact(
    moves.reduce((product, { now }) => timesDecimal(product, now), EXACT_ONE),
    moves.reduce((product, { was }) => timesDecimal(product, was), EXACT_ONE),
  );
}
