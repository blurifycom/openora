import { HOUR_MS } from '@openora/core/contracts';

export const hoursBetween = (from: Date, now: Date) =>
  Math.round(Math.max(0, (now.getTime() - from.getTime()) / HOUR_MS) * 10) / 10;
