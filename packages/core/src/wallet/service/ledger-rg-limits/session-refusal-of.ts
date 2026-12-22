import { type RgLimitsSnapshot, type User, limitSlotKey } from '@openora/core/contracts';
import type { LedgerSessionLimitRow, Refusal } from './ledger-rg-limits.types.js';

const MINUTE_MS = 60_000;

export function sessionOf(snapshot: RgLimitsSnapshot): LedgerSessionLimitRow | null | undefined {
  const { session } = snapshot;
  if (!session) {
    return session;
  }
  return {
    userId: snapshot.userId,
    limitId: session.limitId,
    minutes: session.minutes,
    startedAt: session.startedAt === null ? null : new Date(session.startedAt),
    endsAt: session.endsAt ? new Date(session.endsAt) : null,
  };
}

export const sessionSlotKey = (userId: User['id']) => limitSlotKey(userId, 'session', 'session');

export function sameSession(
  held: LedgerSessionLimitRow | null,
  wanted: LedgerSessionLimitRow | null | undefined,
): boolean {
  if (wanted === undefined) {
    return true;
  }
  if (held === null || wanted === null) {
    return held === wanted;
  }
  return (
    held.limitId === wanted.limitId &&
    held.minutes === wanted.minutes &&
    (held.startedAt?.getTime() ?? null) === (wanted.startedAt?.getTime() ?? null) &&
    (held.endsAt?.getTime() ?? null) === (wanted.endsAt?.getTime() ?? null)
  );
}

function elapsedMinutes(row: LedgerSessionLimitRow, now: Date): number {
  if (row.startedAt === null || (row.endsAt !== null && row.endsAt <= now)) {
    return row.minutes;
  }
  return Math.floor((now.getTime() - row.startedAt.getTime()) / MINUTE_MS);
}

export function sessionRefusalOf(row: LedgerSessionLimitRow, now: Date): Refusal | null {
  const elapsed = elapsedMinutes(row, now);
  if (elapsed < row.minutes) {
    return null;
  }
  return {
    allowed: false,
    limitType: 'session',
    period: 'session',
    limit: String(row.minutes),
    used: String(elapsed),
    currency: null,
  };
}
