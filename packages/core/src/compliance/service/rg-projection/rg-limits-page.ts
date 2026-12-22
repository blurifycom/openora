import { gt, asc } from 'drizzle-orm';
import type { User, RgLimitsSnapshot } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { rgLimitVersion } from '../../schema/index.js';
import { readSnapshots } from './read-snapshots.js';

export async function versionedUsers(
  db: DrizzleDb,
  after: User['id'] | null,
  limit: number,
): Promise<User['id'][]> {
  const rows = await db
    .select({ userId: rgLimitVersion.userId })
    .from(rgLimitVersion)
    .where(after === null ? undefined : gt(rgLimitVersion.userId, after))
    .orderBy(asc(rgLimitVersion.userId))
    .limit(limit);
  return rows.map((row) => row.userId);
}

export async function rgLimitsPage(
  db: DrizzleDb,
  after: User['id'] | null,
  limit: number,
): Promise<RgLimitsSnapshot[]> {
  return readSnapshots(db, await versionedUsers(db, after, limit));
}
