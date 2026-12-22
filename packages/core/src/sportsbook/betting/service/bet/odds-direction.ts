import type { SportsbookBetLeg } from '@openora/core/contracts';
import { EXACT_ONE, DECIMAL_ODDS, timesDecimal, compareExact } from './times-decimal.js';

export function oddsDirection(
  reserved: SportsbookBetLeg[],
  accepted: SportsbookBetLeg[],
): number | null {
  let before = EXACT_ONE;
  let after = EXACT_ONE;
  for (const [i, leg] of reserved.entries()) {
    const was = leg.odds ?? null;
    const now = accepted[i]?.odds ?? null;
    if (was === null || now === null) {
      continue;
    }
    if (!DECIMAL_ODDS.test(was) || !DECIMAL_ODDS.test(now)) {
      return null;
    }
    before = timesDecimal(before, was);
    after = timesDecimal(after, now);
  }
  return compareExact(after, before);
}
