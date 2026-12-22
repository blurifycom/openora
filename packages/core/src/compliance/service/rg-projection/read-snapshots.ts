import { inArray } from 'drizzle-orm';
import type { User, RgLimitsSnapshot } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { rgLimitVersion } from '../../schema/index.js';
import { readSessionClocks } from './read-session-clocks.js';
import { readLimits, type LimitRow, snapshotOf } from './snapshot-of.js';

export async function readSnapshots(
  db: DrizzleDb,
  userIds: readonly User['id'][],
): Promise<RgLimitsSnapshot[]> {
  const { versions, rows, sessions } = await db.transaction(
    async (tx) => ({
      versions: await tx
        .select()
        .from(rgLimitVersion)
        .where(inArray(rgLimitVersion.userId, [...userIds])),
      rows: await readLimits(tx, userIds),
      sessions: await readSessionClocks(tx, userIds),
    }),
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
  const versionOf = new Map(versions.map((row) => [row.userId, row.version]));
  const rowsOf = new Map<User['id'], LimitRow[]>();
  for (const row of rows) {
    rowsOf.set(row.userId, [...(rowsOf.get(row.userId) ?? []), row]);
  }
  const sessionOf = new Map(sessions.map((row) => [row.userId, row]));
  return userIds.map((userId) =>
    snapshotOf({
      userId,
      version: versionOf.get(userId) ?? 0,
      rows: rowsOf.get(userId) ?? [],
      sessionRow: sessionOf.get(userId),
    }),
  );
}
