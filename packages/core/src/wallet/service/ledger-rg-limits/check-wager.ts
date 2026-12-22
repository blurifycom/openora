import type { User, RgLimitDecision } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { assertFresh } from '../shared/assert-fresh.js';
import { checkRgLimits } from './check-rg-limits.js';
import type { RgLimitsDeps } from './deps.js';

export async function checkWager(
  deps: RgLimitsDeps,
  tx: unknown,
  { userId, amount, currency }: { userId: User['id']; amount: string; currency: string },
): Promise<RgLimitDecision> {
  const db = tx as DrizzleTx;
  await assertFresh(db, 'rg_limits', deps.freshness, deps.lateAlert);
  return checkRgLimits(deps, db, {
    userId,
    types: ['wager', 'loss'],
    stake: { currency, total: amount },
    withSession: true,
  });
}
