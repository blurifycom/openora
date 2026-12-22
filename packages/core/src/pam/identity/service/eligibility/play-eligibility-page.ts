import { eq, gt, inArray } from 'drizzle-orm';
import type { User, PlayEligibilitySnapshot } from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import type { DrizzleDb } from '@openora/core/server';
import { user } from '../../schema/index.js';
import { snapshotOf } from './snapshot-of.js';

const committedState = (db: DrizzleDb) =>
  db
    .select({
      userId: user.id,
      rgBlocked: user.rgBlocked,
      rgBlockedUntil: user.rgBlockedUntil,
      isActive: user.isActive,
      banned: user.banned,
      banExpires: user.banExpires,
      status: player.status,
      version: user.playEligibilityVersion,
    })
    .from(user)
    .leftJoin(player, eq(player.userId, user.id));

export async function playEligibilityPage(
  db: DrizzleDb,
  after: User['id'] | null,
  limit: number,
): Promise<PlayEligibilitySnapshot[]> {
  const rows = await committedState(db)
    .where(after === null ? undefined : gt(user.id, after))
    .orderBy(user.id)
    .limit(limit);
  return rows.map((row) => snapshotOf(row.userId, row));
}

export async function playEligibilityOf(
  db: DrizzleDb,
  userIds: readonly User['id'][],
): Promise<PlayEligibilitySnapshot[]> {
  if (userIds.length === 0) {
    return [];
  }
  const rows = await committedState(db).where(inArray(user.id, [...userIds]));
  return rows.map((row) => snapshotOf(row.userId, row));
}
