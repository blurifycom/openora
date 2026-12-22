import { sql } from 'drizzle-orm';
import {
  type PlayEligibilityState,
  type User,
  type PlayEligibilitySnapshot,
  PlayEligibilitySnapshotSchema,
} from '@openora/core/contracts';

export type ProjectionRow = PlayEligibilityState & { userId: User['id']; version: number };

const toDate = (iso: string | null) => (iso === null ? null : new Date(iso));

export function rowOf(input: PlayEligibilitySnapshot): ProjectionRow {
  const snapshot = PlayEligibilitySnapshotSchema.parse(input);
  return {
    ...snapshot,
    rgBlockedUntil: toDate(snapshot.rgBlockedUntil),
    banExpires: toDate(snapshot.banExpires),
  };
}

export const stateOf = (row: PlayEligibilityState): PlayEligibilityState => ({
  rgBlocked: row.rgBlocked,
  rgBlockedUntil: row.rgBlockedUntil,
  isActive: row.isActive,
  banned: row.banned,
  banExpires: row.banExpires,
  status: row.status,
});

const sameInstant = (a: Date | null, b: Date | null) => a?.getTime() === b?.getTime();

export function sameState(a: PlayEligibilityState, b: PlayEligibilityState): boolean {
  return (
    a.rgBlocked === b.rgBlocked &&
    sameInstant(a.rgBlockedUntil, b.rgBlockedUntil) &&
    a.isActive === b.isActive &&
    a.banned === b.banned &&
    sameInstant(a.banExpires, b.banExpires) &&
    a.status === b.status
  );
}

export function isStale(current: ProjectionRow | undefined, wanted: ProjectionRow): boolean {
  return (
    !current ||
    current.version < wanted.version ||
    (current.version === wanted.version && !sameState(current, wanted))
  );
}

export const fromExcluded = {
  rgBlocked: sql`excluded.rg_blocked`,
  rgBlockedUntil: sql`excluded.rg_blocked_until`,
  isActive: sql`excluded.is_active`,
  banned: sql`excluded.banned`,
  banExpires: sql`excluded.ban_expires`,
  status: sql`excluded.status`,
  version: sql`excluded.version`,
  updatedAt: sql`now()`,
};
