import { and, eq } from 'drizzle-orm';
import { type User, PROJECTION_REPAIR_REQUEST_MAX_USERS } from '@openora/core/contracts';
import {
  type DrizzleDb,
  type DrizzleTx,
  withAdvisoryXactLock,
  type EventBus,
} from '@openora/core/server';
import { userLimit } from '../../schema/index.js';
import { createRgLimitsPublisher } from './create-rg-limits-publisher.js';
import { log } from './deps.js';
import { versionLockKey } from './publish-rg-limits.js';
import { sessionLimitRow } from './read-session-clocks.js';

export async function republishCounted(
  db: DrizzleDb,
  publisher: ReturnType<typeof createRgLimitsPublisher>,
  userIds: readonly User['id'][],
): Promise<number> {
  return userIds.length - (await republishRgLimits(db, publisher, userIds)).length;
}

export async function republishSessionLimit(
  tx: DrizzleTx,
  publisher: Pick<ReturnType<typeof createRgLimitsPublisher>, 'publish'>,
  userId: User['id'],
): Promise<void> {
  await withAdvisoryXactLock(tx, versionLockKey(userId), async () => {
    const [row] = await tx
      .select({ id: userLimit.id })
      .from(userLimit)
      .where(and(eq(userLimit.userId, userId), sessionLimitRow))
      .limit(1);
    if (row) {
      await publisher.publish(tx, userId);
    }
  });
}

export async function stopSessionLimitClock(
  tx: DrizzleTx,
  publisher: Pick<ReturnType<typeof createRgLimitsPublisher>, 'publish'>,
  events: Pick<EventBus, 'emitInTransaction'>,
  userId: User['id'],
): Promise<void> {
  try {
    await tx.transaction((savepoint) => republishSessionLimit(savepoint, publisher, userId));
  } catch (err) {
    log.error({ err, userId }, 'compliance: session limit re-publish failed, repair requested');
    await events.emitInTransaction(tx, 'compliance.rg_limits.repair_requested', {
      userIds: [userId],
    });
  }
}

export async function republishRgLimits(
  db: Pick<DrizzleDb, 'transaction'>,
  publisher: Pick<ReturnType<typeof createRgLimitsPublisher>, 'publish'>,
  userIds: readonly User['id'][],
): Promise<User['id'][]> {
  const failed: User['id'][] = [];
  for (const userId of userIds) {
    try {
      await db.transaction((tx) => publisher.publish(tx, userId));
    } catch (err) {
      log.error({ err, userId }, 'compliance: re-publishing limits failed');
      failed.push(userId);
    }
  }
  return failed;
}

export async function requestRgLimitsRepair(
  db: Pick<DrizzleDb, 'transaction'>,
  events: Pick<EventBus, 'emitInTransaction'>,
  userIds: readonly User['id'][],
): Promise<User['id'][]> {
  const failed: User['id'][] = [];
  for (let from = 0; from < userIds.length; from += PROJECTION_REPAIR_REQUEST_MAX_USERS) {
    const batch = userIds.slice(from, from + PROJECTION_REPAIR_REQUEST_MAX_USERS);
    try {
      await db.transaction((tx) =>
        events.emitInTransaction(tx, 'compliance.rg_limits.repair_requested', { userIds: batch }),
      );
    } catch (err) {
      log.error({ err, players: batch.length }, 'compliance: requesting a limits repair failed');
      failed.push(...batch);
    }
  }
  return failed;
}
