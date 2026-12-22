import type { User } from '@openora/core/contracts';
import { mapConcurrent } from '@openora/core/server';
import { isAtThreshold, thresholdPct } from './limit-type-verdict.js';
import { sessionLimitHolders, readSessionClocks } from '../rg-projection/read-session-clocks.js';
import { clearRgFlag } from './clear-rg-flag.js';
import type { RgMonitorDeps } from './deps.js';
import { raiseRgFlag } from './raise-rg-flag.js';

const SWEEP_CONCURRENCY = 10;

const SWEEP_PAGE_SIZE = 1000;

export async function sweepRgFlags(deps: RgMonitorDeps) {
  const now = new Date();
  let after: User['id'] | null = null;
  for (;;) {
    const holders = await sessionLimitHolders(deps.drizzle.db, {
      after,
      limit: SWEEP_PAGE_SIZE,
    });
    const clocks = await readSessionClocks(
      deps.drizzle.db,
      holders.map((row) => row.userId),
    );
    await mapConcurrent(clocks, SWEEP_CONCURRENCY, ({ userId, minutes, startedAt }) => {
      const elapsedMinutes = startedAt ? (now.getTime() - Date.parse(startedAt)) / 60000 : 0;

      if (startedAt && isAtThreshold(elapsedMinutes, minutes)) {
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
      return clearRgFlag(deps, userId, 'session_time', null);
    });
    if (holders.length < SWEEP_PAGE_SIZE) {
      return;
    }
    after = holders.at(-1)?.userId ?? null;
  }
}
