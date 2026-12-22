import { gte, sql, count, and, isNull, isNotNull } from 'drizzle-orm';
import type { User, RgLimitLedgerPort } from '@openora/core/contracts';
import type { EventBus, DrizzleDb } from '@openora/core/server';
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
    for (let i = 0; i < rows.length; i += batchSize) {
      yield rows.slice(i, i + batchSize).map((row) => row.userId);
    }
    return;
  }
  let after: User['id'] | null = null;
  for (;;) {
    const userIds = await versionedUsers(db, after, batchSize);
    if (userIds.length === 0) {
      return;
    }
    yield userIds;
    after = userIds.at(-1) ?? null;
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
  let repaired = 0;
  try {
    repaired += await republishStaleSessionStarts(db, {
      publisher,
      batchSize,
      recentOnly: changedSince !== undefined,
      signal,
    });
  } catch (err) {
    rgProjectionLogger.error({ err }, 'compliance: re-publishing stale session starts failed');
  }
  for await (const userIds of userBatches(db, batchSize, changedSince)) {
    signal?.throwIfAborted();
    repaired += await republishCounted(
      db,
      publisher,
      await ledger.drifted(await readSnapshots(db, userIds)),
    );
  }
  return repaired;
}
