import { DAY_MS } from '@openora/core/contracts';
import type { RankPayoutAnchors } from '../../contract/index.js';
import { keyFor, isoWeekday } from './key-for.js';
import type { RankPeriodKind } from './rank-period-kinds.js';

export type RankPeriod = {
  start: Date;
  end: Date;
  sourceRef: string;
};

export function lastCompletePeriod(
  kind: RankPeriodKind,
  now: Date,
  anchors: RankPayoutAnchors,
): RankPeriod {
  if (kind === 'daily') {
    const end = atHour(now, anchors.dailyHour);
    const start = new Date(end.getTime() - DAY_MS);
    return { start, end, sourceRef: keyFor('daily', start) };
  }

  if (kind === 'weekly') {
    const end = lastWeekdayAtHour(now, anchors.weeklyDay, anchors.dailyHour);
    const start = new Date(end.getTime() - 7 * DAY_MS);
    return { start, end, sourceRef: keyFor('weekly', start) };
  }

  const end = lastMonthDayAtHour(now, anchors.monthlyDay, anchors.dailyHour);
  const start = new Date(
    Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 1, end.getUTCDate(), end.getUTCHours()),
  );
  return { start, end, sourceRef: keyFor('monthly', start) };
}

function atHour(now: Date, hour: number) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour);
  return new Date(today <= now.getTime() ? today : today - DAY_MS);
}

function lastWeekdayAtHour(now: Date, weekday: number, hour: number) {
  const candidate = atHour(now, hour);
  const back = (isoWeekday(candidate) - weekday + 7) % 7;
  return new Date(candidate.getTime() - back * DAY_MS);
}

function lastMonthDayAtHour(now: Date, dayOfMonth: number, hour: number) {
  const thisMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), dayOfMonth, hour);
  return new Date(
    thisMonth <= now.getTime()
      ? thisMonth
      : Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, dayOfMonth, hour),
  );
}
