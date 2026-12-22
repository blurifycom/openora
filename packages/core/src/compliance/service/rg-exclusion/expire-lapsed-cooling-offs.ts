import { and, eq, lte } from 'drizzle-orm';
import { mapConcurrent, withAdvisoryXactLock } from '@openora/core/server';
import { rgExclusion } from '../../schema/index.js';
import type { RgDeps } from '../rg-limit/deps.js';
import { notifyRgPlayer } from '../shared/notify-rg-player.js';
import { exclusionLockKey } from './exclusion-lock-key.js';
import { syncExclusionEnforcement } from './sync-exclusion-enforcement.js';

const SWEEP_CONCURRENCY = 10;

export async function expireLapsedCoolingOffs(deps: RgDeps): Promise<void> {
  const now = new Date();
  const lapsedFilter = and(
    eq(rgExclusion.kind, 'cooling_off'),
    eq(rgExclusion.status, 'active'),
    lte(rgExclusion.expiresAt, now),
  );
  const candidates = await deps.drizzle.db
    .selectDistinct({ userId: rgExclusion.userId })
    .from(rgExclusion)
    .where(lapsedFilter);
  const playerIds = await deps.identityReader.getPlayerIdsByUserIdsSafe(
    candidates.map((r) => r.userId),
  );
  const lapsed = await deps.drizzle.db.transaction(async (tx) => {
    const expired = await tx
      .update(rgExclusion)
      .set({ status: 'expired' })
      .where(lapsedFilter)
      .returning({
        id: rgExclusion.id,
        userId: rgExclusion.userId,
        expiresAt: rgExclusion.expiresAt,
      });
    for (const row of expired) {
      await deps.events.emitInTransaction(tx, 'rg.cooling_off.expired', {
        userId: row.userId,
        playerId: playerIds.get(row.userId) ?? null,
        exclusionId: row.id,
        expiresAt: (row.expiresAt ?? now).toISOString(),
      });
    }
    return expired;
  });
  const lapsedUserIds = [...new Set(lapsed.map((r) => r.userId))];
  await mapConcurrent(lapsedUserIds, SWEEP_CONCURRENCY, (userId) =>
    deps.drizzle.db.transaction((tx) =>
      withAdvisoryXactLock(tx, exclusionLockKey(userId), () =>
        syncExclusionEnforcement(deps, userId, tx),
      ),
    ),
  );

  await mapConcurrent(lapsed, SWEEP_CONCURRENCY, (row) =>
    notifyRgPlayer(
      deps,
      row.userId,
      { key: 'rgCoolingOffLifted', data: { initiatedBy: 'system' } },
      row.id,
    ),
  );
}
