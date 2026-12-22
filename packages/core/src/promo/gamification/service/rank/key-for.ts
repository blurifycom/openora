import { isoDay } from '@openora/core/contracts';
import type { RankPeriodKind } from './rank-period-kinds.js';

const hourKey = (date: Date) => String(date.getUTCHours()).padStart(2, '0');

export const isoWeekday = (date: Date) => date.getUTCDay() || 7;

export function keyFor(kind: RankPeriodKind, start: Date) {
  if (kind === 'daily') {
    return `rank-daily:${isoDay(start)}T${hourKey(start)}`;
  }
  return `rank-${kind}:${isoDay(start)}`;
}
