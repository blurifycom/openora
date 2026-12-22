import { eq, sql, inArray } from 'drizzle-orm';
import type { User, PlayEligibilitySnapshot } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { ledgerPlayEligibility } from '../../schema/index.js';
import { beat } from '../shared/assert-fresh.js';
import { playEligibilityLogger, type PlayEligibilityDeps } from './deps.js';
import { rowOf, fromExcluded, type ProjectionRow, sameState, isStale } from './is-stale.js';

export type ProjectionComparison = {
  behind: User['id'][];
  differing: User['id'][];
  ahead: User['id'][];
};

export async function writeEligibility(
  snapshot: PlayEligibilitySnapshot,
  tx: unknown,
): Promise<void> {
  const db = tx as DrizzleTx;
  const row = rowOf(snapshot);
  const [held] = await db
    .select({ version: ledgerPlayEligibility.version })
    .from(ledgerPlayEligibility)
    .where(eq(ledgerPlayEligibility.userId, row.userId))
    .limit(1);
  if (held && held.version > row.version) {
    playEligibilityLogger.error(
      { userId: row.userId, heldVersion: held.version, version: row.version },
      'ledger_play_eligibility held a version ahead of identity; overwritten',
    );
  }
  await db
    .insert(ledgerPlayEligibility)
    .values(row)
    .onConflictDoUpdate({ target: ledgerPlayEligibility.userId, set: fromExcluded });
}

export async function writeEligibilityFromRemote(
  snapshot: PlayEligibilitySnapshot,
  tx: unknown,
): Promise<void> {
  await (tx as DrizzleTx)
    .insert(ledgerPlayEligibility)
    .values(rowOf(snapshot))
    .onConflictDoUpdate({
      target: ledgerPlayEligibility.userId,
      set: fromExcluded,
      setWhere: sql`${ledgerPlayEligibility.version} <= excluded.version`,
    });
}

export function beatEligibility(deps: PlayEligibilityDeps): Promise<void> {
  return beat(deps.drizzle.db, 'play_eligibility');
}

export async function reconcileEligibility(
  deps: PlayEligibilityDeps,
  snapshots: readonly PlayEligibilitySnapshot[],
): Promise<number> {
  const newest = new Map<User['id'], ProjectionRow>();
  for (const row of snapshots.map(rowOf)) {
    if ((newest.get(row.userId)?.version ?? -1) < row.version) {
      newest.set(row.userId, row);
    }
  }
  if (newest.size === 0) {
    return 0;
  }
  const db = deps.drizzle.db;
  const stale = await staleOf(deps, [...newest.values()]);
  if (stale.length === 0) {
    return 0;
  }
  const result = await db
    .insert(ledgerPlayEligibility)
    .values(stale)
    .onConflictDoUpdate({
      target: ledgerPlayEligibility.userId,
      set: fromExcluded,
      setWhere: sql`${ledgerPlayEligibility.version} < excluded.version
          OR (${ledgerPlayEligibility.version} = excluded.version
            AND (${ledgerPlayEligibility.rgBlocked}, ${ledgerPlayEligibility.rgBlockedUntil},
                 ${ledgerPlayEligibility.isActive}, ${ledgerPlayEligibility.banned},
                 ${ledgerPlayEligibility.banExpires}, ${ledgerPlayEligibility.status})
            IS DISTINCT FROM (excluded.rg_blocked, excluded.rg_blocked_until, excluded.is_active,
                 excluded.banned, excluded.ban_expires, excluded.status))`,
    });
  return result.rowCount ?? 0;
}

export async function compareEligibility(
  deps: PlayEligibilityDeps,
  snapshots: readonly PlayEligibilitySnapshot[],
): Promise<ProjectionComparison> {
  const rows = snapshots.map(rowOf);
  const heldBy = await readHeldRows(deps, rows);
  const users = (pick: (held: ProjectionRow | undefined, row: ProjectionRow) => boolean) =>
    rows.filter((row) => pick(heldBy.get(row.userId), row)).map((row) => row.userId);
  return {
    behind: users((held, row) => !held || held.version < row.version),
    differing: users(
      (held, row) => !!held && held.version === row.version && !sameState(held, row),
    ),
    ahead: users((held, row) => !!held && held.version > row.version && !sameState(held, row)),
  };
}

async function staleOf(
  deps: PlayEligibilityDeps,
  rows: readonly ProjectionRow[],
): Promise<ProjectionRow[]> {
  const heldBy = await readHeldRows(deps, rows);
  return rows.filter((row) => isStale(heldBy.get(row.userId), row));
}

async function readHeldRows(deps: PlayEligibilityDeps, rows: readonly ProjectionRow[]) {
  const held =
    rows.length === 0
      ? []
      : await deps.drizzle.db
          .select()
          .from(ledgerPlayEligibility)
          .where(
            inArray(
              ledgerPlayEligibility.userId,
              rows.map((row) => row.userId),
            ),
          );
  return new Map(held.map((row) => [row.userId, row]));
}
