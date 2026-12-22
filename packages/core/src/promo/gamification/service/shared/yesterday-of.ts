import { isoDay, DAY_MS } from '@openora/core/contracts';

export const yesterdayOf = (now: Date) => isoDay(new Date(now.getTime() - DAY_MS));
