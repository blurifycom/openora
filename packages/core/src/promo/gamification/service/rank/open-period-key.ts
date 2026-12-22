import type { RankPayoutAnchors } from '../../contract/index.js';
import { keyFor } from './key-for.js';
import { lastCompletePeriod } from './last-complete-period.js';
import type { RankPeriodKind } from './rank-period-kinds.js';

export function openPeriodKey(kind: RankPeriodKind, now: Date, anchors: RankPayoutAnchors): string {
  const start = lastCompletePeriod(kind, now, anchors).end;
  return keyFor(kind, start);
}
