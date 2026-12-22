import { mapConcurrent, walkPages } from '@openora/core/server';
import { isAtThreshold, thresholdPct } from './limit-type-verdict.js';
import { sessionLimitHolders, readSessionClocks } from '../rg-projection/read-session-clocks.js';
import { clearRgFlag } from './clear-rg-flag.js';
import type { RgMonitorDeps } from './deps.js';
import { raiseRgFlag } from './raise-rg-flag.js';

const SWEEP_CONCURRENCY = 10;

const SWEEP_PAGE_SIZE = 1000;

export async function sweepRgFlags(deps: RgMonitorDeps) {
  const now = new Date();
  const db = deps.drizzle.db;
  const holderPages = walkPages({
    read: (after: string | null) => sessionLimitHolders(db, { after, limit: SWEEP_PAGE_SIZE }),
    next: (holders) => (holders.length < SWEEP_PAGE_SIZE ? null : holders.at(-1)?.userId),
  });
  for await (const holders of holderPages) {
    const clocks = await readSessionClocks(
      db,
      holders.map((row) => row.userId),
    );
    await mapConcurrent(clocks, SWEEP_CONCURRENCY, (clock) => flagSessionTime(deps, clock, now));
  }
}

function flagSessionTime(
  deps: RgMonitorDeps,
  { userId, minutes, startedAt }: Awaited<ReturnType<typeof readSessionClocks>>[number],
  now: Date,
) {
  const elapsedMinutes = startedAt ? (now.getTime() - Date.parse(startedAt)) / 60000 : 0;
  if (!startedAt || !isAtThreshold(elapsedMinutes, minutes)) {
    return clearRgFlag(deps, userId, 'session_time', null);
  }
  return raiseRgFlag(deps, {
    userId,
    flagType: 'session_time',
    limitType: null,
    detail: {
      sessionMinutes: elapsedMinutes,
      limitMinutes: minutes,
      pct: thresholdPct(elapsedMinutes, minutes),
    },
  });
}
