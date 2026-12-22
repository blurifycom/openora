import { isoDay } from '@openora/core/contracts';
import { yesterdayOf } from './yesterday-of.js';

export const isStreakLive = (lastQualifyingDay: string | null, now: Date) =>
  lastQualifyingDay === isoDay(now) || lastQualifyingDay === yesterdayOf(now);
