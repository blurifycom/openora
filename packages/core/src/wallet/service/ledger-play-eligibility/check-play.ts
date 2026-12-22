import { sql, eq } from 'drizzle-orm';
import {
  type User,
  type PlayRefusal,
  playRefusalOf,
  type PlayEligibilityState,
} from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { ledgerPlayEligibility } from '../../schema/index.js';
import { assertFresh } from '../shared/assert-fresh.js';
import type { PlayEligibilityDeps } from './deps.js';
import { stateOf } from './is-stale.js';

type EligibilityRead = { row: typeof ledgerPlayEligibility.$inferSelect; now: Date };

const rgBlockedNow = ({ row, now }: EligibilityRead): boolean =>
  row.rgBlocked && (row.rgBlockedUntil === null || row.rgBlockedUntil > now);

async function readEligibility(
  deps: PlayEligibilityDeps,
  userId: User['id'],
  tx: unknown,
  refuses: (read: EligibilityRead) => boolean,
) {
  const db = (tx as DrizzleTx | undefined) ?? deps.drizzle.db;
  const query = db
    .select({
      row: ledgerPlayEligibility,
      now: sql`now()`.mapWith(ledgerPlayEligibility.updatedAt),
    })
    .from(ledgerPlayEligibility)
    .where(eq(ledgerPlayEligibility.userId, userId))
    .limit(1);
  const [read] = tx ? await query.for('share') : await query;
  if (!read || !refuses(read)) {
    await assertFresh(db, 'play_eligibility', deps.freshness, deps.lateAlert);
  }
  return read;
}

export async function isRestricted(
  deps: PlayEligibilityDeps,
  userId: User['id'],
  tx?: unknown,
): Promise<boolean> {
  const read = await readEligibility(deps, userId, tx, rgBlockedNow);
  return read ? rgBlockedNow(read) : true;
}

export async function checkPlay(
  deps: PlayEligibilityDeps,
  userId: User['id'],
  tx?: unknown,
): Promise<PlayRefusal | null> {
  const read = await readEligibility(
    deps,
    userId,
    tx,
    ({ row, now }) => playRefusalOf(row, now) !== null,
  );
  return read ? playRefusalOf(read.row, read.now) : 'account_inactive';
}

export async function eligibilityOf(
  deps: PlayEligibilityDeps,
  userId: User['id'],
  tx?: unknown,
): Promise<PlayEligibilityState | null> {
  const read = await readEligibility(deps, userId, tx, () => false);
  return read ? stateOf(read.row) : null;
}

export async function eligibilitiesOf(
  deps: PlayEligibilityDeps,
  userIds: readonly User['id'][],
  tx?: unknown,
): Promise<Map<User['id'], PlayEligibilityState>> {
  if (userIds.length === 0) {
    return new Map();
  }
  const db = (tx as DrizzleTx | undefined) ?? deps.drizzle.db;
  await assertFresh(db, 'play_eligibility', deps.freshness, deps.lateAlert);
  const query = db
    .select()
    .from(ledgerPlayEligibility)
    .where(sql`${ledgerPlayEligibility.userId} = ANY(${sql.param([...new Set(userIds)])}::uuid[])`);
  const rows = tx ? await query.for('share') : await query;
  return new Map(rows.map((row) => [row.userId, stateOf(row)]));
}
