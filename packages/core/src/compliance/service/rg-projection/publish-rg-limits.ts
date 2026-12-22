import { sql, eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLock } from '@openora/core/server';
import { rgLimitVersion } from '../../schema/index.js';
import type { RgLimitsPublishDeps } from './deps.js';
import { activeSignInOf, activeUntilOf, readSessionClocks } from './read-session-clocks.js';
import { rgLimitsSnapshotOf, readProjectedLimits } from './rg-limits-snapshot-of.js';

export const versionLockKey = (userId: User['id']) => `rg-limit-version:${userId}`;

export async function publishRgLimits(
  deps: RgLimitsPublishDeps,
  tx: DrizzleTx,
  userId: User['id'],
  options: { loosening?: boolean } = {},
): Promise<void> {
  await withAdvisoryXactLock(tx, versionLockKey(userId), () =>
    publishRgLimitsLocked(deps, tx, userId, options),
  );
}

async function publishRgLimitsLocked(
  deps: RgLimitsPublishDeps,
  tx: DrizzleTx,
  userId: User['id'],
  { loosening = false }: { loosening?: boolean },
): Promise<void> {
  await tx
    .insert(rgLimitVersion)
    .values({ userId, version: 1 })
    .onConflictDoUpdate({
      target: rgLimitVersion.userId,
      set: { version: sql`${rgLimitVersion.version} + 1` },
    });
  const [bumped] = await tx
    .update(rgLimitVersion)
    .set({ sessionStartedAt: activeSignInOf(userId), sessionEndsAt: activeUntilOf(userId) })
    .where(eq(rgLimitVersion.userId, userId))
    .returning({ version: rgLimitVersion.version });
  if (!bumped) {
    throw new Error(`rg_limit_version upsert returned no row for ${userId}`);
  }
  const [sessionRow] = await readSessionClocks(tx, [userId]);
  const snapshot = rgLimitsSnapshotOf({
    userId,
    version: bumped.version,
    rows: await readProjectedLimits(tx, [userId]),
    sessionRow,
  });
  if (!loosening || !deps.ledger.remote) {
    await deps.ledger.write(snapshot, tx);
  }
  await deps.events?.emitInTransaction(tx, 'compliance.rg_limits.changed', snapshot);
}
