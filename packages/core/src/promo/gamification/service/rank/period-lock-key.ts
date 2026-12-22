import type { RankPeriodKind } from './rank-period-kinds.js';

export const periodLockKey = (kind: RankPeriodKind, periodKey: string) =>
  `promo_rank_period:${kind}:${periodKey}`;
