import { or, and, eq } from 'drizzle-orm';
import { type DrizzleTx, withAdvisoryXactLocks } from '@openora/core/server';
import { type PromoRankConfig, promoRankPeriodPayout } from '../../schema/index.js';
import { RANK_PERIOD_KINDS } from './rank-period-kinds.js';
import { openPeriodKey } from './open-period-key.js';
import { periodLockKey } from './period-lock-key.js';
import type { NetLossPeriod } from './rank.types.js';

export async function findNetLossPeriods(
  tx: DrizzleTx,
  opened: Date,
  anchors: PromoRankConfig['payoutAnchors'],
  now: Date,
): Promise<NetLossPeriod[]> {
  const periods = RANK_PERIOD_KINDS.map((kind) => ({
    kind,
    periodKey: openPeriodKey(kind, opened, anchors),
    open: openPeriodKey(kind, now, anchors),
  }));
  const closed = periods.filter(({ periodKey, open }) => periodKey !== open);
  const pinned =
    closed.length === 0
      ? []
      : await withAdvisoryXactLocks(
          tx,
          closed.map(({ kind, periodKey }) => periodLockKey(kind, periodKey)),
          () =>
            tx
              .select({
                kind: promoRankPeriodPayout.kind,
                periodKey: promoRankPeriodPayout.periodKey,
              })
              .from(promoRankPeriodPayout)
              .where(
                or(
                  ...closed.map(({ kind, periodKey }) =>
                    and(
                      eq(promoRankPeriodPayout.kind, kind),
                      eq(promoRankPeriodPayout.periodKey, periodKey),
                    ),
                  ),
                ),
              ),
          'shared',
        );
  return periods.map(({ kind, periodKey, open }) => ({
    kind,
    periodKey: pinned.some((paid) => paid.kind === kind && paid.periodKey === periodKey)
      ? open
      : periodKey,
  }));
}
