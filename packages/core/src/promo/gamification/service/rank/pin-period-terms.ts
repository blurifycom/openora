import { and, eq } from 'drizzle-orm';
import { withAdvisoryXactLocks } from '@openora/core/server';
import type { RankPeriodicRewardTerms } from '../../contract/index.js';
import { promoRankPeriodPayout } from '../../schema/index.js';
import { type RankPeriodKind } from './rank-period-kinds.js';
import { type RankPeriod } from './last-complete-period.js';
import { periodLockKey } from './period-lock-key.js';
import type { RankPayoutDeps } from '../shared/deps.js';
import { isClaimMode } from './is-claim-mode.js';

export async function pinPeriodTerms(
  deps: RankPayoutDeps,
  kind: RankPeriodKind,
  period: RankPeriod,
  current: RankPeriodicRewardTerms,
): Promise<RankPeriodicRewardTerms> {
  const db = deps.drizzle.db;
  await db.transaction((tx) =>
    withAdvisoryXactLocks(tx, [periodLockKey(kind, period.sourceRef)], () =>
      tx
        .insert(promoRankPeriodPayout)
        .values({ kind, periodKey: period.sourceRef, terms: current })
        .onConflictDoNothing(),
    ),
  );
  const [pinned] = await db
    .select({ terms: promoRankPeriodPayout.terms })
    .from(promoRankPeriodPayout)
    .where(
      and(
        eq(promoRankPeriodPayout.kind, kind),
        eq(promoRankPeriodPayout.periodKey, period.sourceRef),
      ),
    );
  if (!pinned) {
    throw new Error(`rank periodic payout: no terms pinned for ${period.sourceRef}`);
  }
  if (isClaimMode(pinned.terms) !== isClaimMode(current)) {
    deps.logger.warn(
      { kind, sourceRef: period.sourceRef, pinned: pinned.terms.payout ?? 'bonus' },
      'rank payout mode changed mid-period - the period finishes in the mode it started in',
    );
  }
  return pinned.terms;
}
