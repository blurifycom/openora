import { eq, asc } from 'drizzle-orm';
import type { RgStanding, User } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { type RgExclusionRow, rgExclusion } from '../../schema/index.js';

type ExclusionFacts = Pick<
  RgStanding,
  | 'activeExclusions'
  | 'selfExclusionsOnRecord'
  | 'lastSelfExclusionEndedAt'
  | 'lastCoolingOffEndedAt'
>;

type ExclusionRow = Pick<
  RgExclusionRow,
  'kind' | 'status' | 'isPermanent' | 'startsAt' | 'expiresAt' | 'liftedAt'
>;

export async function readExclusionFacts(
  tx: DrizzleTx,
  userId: User['id'],
  now: Date,
): Promise<ExclusionFacts> {
  const rows = await tx
    .select({
      kind: rgExclusion.kind,
      status: rgExclusion.status,
      isPermanent: rgExclusion.isPermanent,
      startsAt: rgExclusion.startsAt,
      expiresAt: rgExclusion.expiresAt,
      liftedAt: rgExclusion.liftedAt,
    })
    .from(rgExclusion)
    .where(eq(rgExclusion.userId, userId))
    .orderBy(asc(rgExclusion.startsAt));
  const inForce = rows.filter((row) => isInForce(row, now));
  return {
    activeExclusions: inForce.map(({ kind, startsAt, expiresAt, isPermanent }) => ({
      kind,
      startsAt,
      expiresAt,
      isPermanent,
    })),
    selfExclusionsOnRecord: rows.filter((row) => row.kind === 'self_exclusion').length,
    lastSelfExclusionEndedAt: latestEnd(rows, 'self_exclusion', now),
    lastCoolingOffEndedAt: latestEnd(rows, 'cooling_off', now),
  };
}

export function isInForce(row: ExclusionRow, now: Date): boolean {
  if (row.status !== 'active') {
    return false;
  }
  return row.kind === 'self_exclusion' || (row.expiresAt !== null && row.expiresAt > now);
}

export function endedAt(row: ExclusionRow, now: Date): Date | null {
  if (row.status === 'lifted') {
    return ranOutBeforeLift(row) ? row.expiresAt : row.liftedAt;
  }
  if (row.status === 'expired') {
    return row.expiresAt;
  }
  if (row.kind === 'cooling_off' && row.expiresAt !== null && row.expiresAt <= now) {
    return row.expiresAt;
  }
  return null;
}

export function ranOutBeforeLift(row: ExclusionRow): boolean {
  return (
    row.kind === 'cooling_off' &&
    row.liftedAt !== null &&
    row.expiresAt !== null &&
    row.expiresAt < row.liftedAt
  );
}

export function latestEnd(rows: readonly ExclusionRow[], kind: ExclusionRow['kind'], now: Date) {
  let latest: Date | null = null;
  for (const row of rows) {
    const end = row.kind === kind ? endedAt(row, now) : null;
    if (end !== null && (latest === null || end > latest)) {
      latest = end;
    }
  }
  return latest;
}
