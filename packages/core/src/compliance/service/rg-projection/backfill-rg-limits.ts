import { gte, sql, count, and, isNull, isNotNull } from 'drizzle-orm';
import type { User, RgLimitLedgerPort } from '@openora/core/contracts';
import { chunk, foldAsync, walkPages, type EventBus, type DrizzleDb } from '@openora/core/server';
import { userLimit, rgLimitVersion } from '../../schema/index.js';
import { createRgLimitsPublisher } from './create-rg-limits-publisher.js';
import { rgProjectionLogger } from './deps.js';
import { readSnapshots } from './read-snapshots.js';
import { republishCounted } from './republish-rg-limits.js';
import { republishStaleSessionStarts } from './republish-stale-session-starts.js';
import { versionedUsers } from './rg-limits-page.js';

export type BackfillRgLimitsOptions = {
  batchSize?: number;
  signal?: AbortSignal;
  changedSince?: Date;
  events?: Pick<EventBus, 'emitInTransaction'> | null;
};

async function* userBatches(
  db: DrizzleDb,
  batchSize: number,
  changedSince: Date | undefined,
): AsyncGenerator<User['id'][]> {
  if (changedSince) {
    const rows = await db
      .selectDistinct({ userId: userLimit.userId })
      .from(userLimit)
      .where(gte(userLimit.updatedAt, changedSince));
    yield* chunk(
      rows.map((row) => row.userId),
      batchSize,
    );
    return;
  }
  const pages = walkPages({
    read: (after: User['id'] | null) => versionedUsers(db, after, batchSize),
    next: (userIds) => userIds.at(-1),
  });
  for await (const userIds of pages) {
    if (userIds.length > 0) {
      yield userIds;
    }
  }
}

async function warnAboutUnpinnedLimits(db: DrizzleDb): Promise<void> {
  const [unpinned] = await db
    .select({ rows: count() })
    .from(userLimit)
    .where(and(isNull(userLimit.currency), isNotNull(userLimit.amount)));
  if (unpinned && unpinned.rows > 0) {
    rgProjectionLogger.warn(
      { rows: unpinned.rows },
      'money limits without a currency refuse every move until an admin override sets one',
    );
  }
}

async function healSessionStarts(
  ...args: Parameters<typeof republishStaleSessionStarts>
): Promise<number> {
  try {
    return await republishStaleSessionStarts(...args);
  } catch (err) {
    rgProjectionLogger.error({ err }, 'compliance: re-publishing stale session starts failed');
    return 0;
  }
}

export async function backfillRgLimits(
  db: DrizzleDb,
  ledger: Pick<RgLimitLedgerPort, 'write' | 'drifted'>,
  { batchSize = 500, signal, changedSince, events = null }: BackfillRgLimitsOptions = {},
): Promise<number> {
  const publisher = createRgLimitsPublisher(ledger, events);
  if (!changedSince) {
    await db.execute(sql`
      insert into ${rgLimitVersion} (user_id, version)
      select distinct ${userLimit.userId}, 0 from ${userLimit}
      on conflict do nothing
    `);
    await warnAboutUnpinnedLimits(db);
  }
  const healed = await healSessionStarts(db, {
    publisher,
    batchSize,
    recentOnly: changedSince !== undefined,
    signal,
  });
  return foldAsync(userBatches(db, batchSize, changedSince), {
    seed: healed,
    step: async (repaired, userIds) => {
      signal?.throwIfAborted();
      const drifted = await ledger.drifted(await readSnapshots(db, userIds));
      return repaired + (await republishCounted(db, publisher, drifted));
    },
  });
}
