import { eq, and, notInArray, sql } from 'drizzle-orm';
import { type RgLimitsSnapshot, type User, limitSlotKey } from '@openora/core/contracts';
import { moneyCompare } from '@openora/core/server';
import { ledgerSessionLimit, ledgerUserLimit } from '../../schema/index.js';
import type { RgLimitsDb } from './deps.js';
import type { RgLimitRow, LedgerSessionLimitRow } from './ledger-rg-limits.types.js';
import { sessionSlotKey, sessionOf } from './session-refusal-of.js';

export function rowsOf(snapshot: RgLimitsSnapshot): RgLimitRow[] {
  return snapshot.limits.map((limit) => ({
    limitId: limit.limitId,
    userId: snapshot.userId,
    type: limit.type,
    period: limit.period,
    amount: limit.amount,
    currency: limit.currency,
    changedAt: new Date(limit.changedAt),
  }));
}

export const projectionKey = (userId: User['id']) => `rg-limit-projection:${userId}`;

export const slotsOf = (snapshot: RgLimitsSnapshot) => [
  ...new Set([
    ...snapshot.limits.map((limit) => limitSlotKey(snapshot.userId, limit.type, limit.period)),
    ...(snapshot.session ? [sessionSlotKey(snapshot.userId)] : []),
  ]),
];

async function replaceSession(
  db: RgLimitsDb,
  userId: User['id'],
  row: LedgerSessionLimitRow | null | undefined,
) {
  if (row === undefined) {
    return;
  }
  if (row === null) {
    await db.delete(ledgerSessionLimit).where(eq(ledgerSessionLimit.userId, userId));
    return;
  }
  await db
    .insert(ledgerSessionLimit)
    .values(row)
    .onConflictDoUpdate({
      target: ledgerSessionLimit.userId,
      set: {
        limitId: row.limitId,
        minutes: row.minutes,
        startedAt: row.startedAt,
        endsAt: row.endsAt,
      },
    });
}

export async function replaceProjection(db: RgLimitsDb, snapshot: RgLimitsSnapshot) {
  await replaceRows(db, snapshot.userId, rowsOf(snapshot));
  await replaceSession(db, snapshot.userId, sessionOf(snapshot));
}

export function sameRows(held: readonly RgLimitRow[], wanted: readonly RgLimitRow[]): boolean {
  const heldById = new Map(held.map((row) => [row.limitId, row]));
  return (
    held.length === wanted.length &&
    wanted.every((row) => {
      const current = heldById.get(row.limitId);
      return (
        current !== undefined &&
        current.type === row.type &&
        current.period === row.period &&
        moneyCompare(current.amount, row.amount) === 0 &&
        current.currency === row.currency &&
        current.changedAt.getTime() === row.changedAt.getTime()
      );
    })
  );
}

async function replaceRows(db: RgLimitsDb, userId: User['id'], rows: readonly RgLimitRow[]) {
  const ids = rows.map((row) => row.limitId);
  await db
    .delete(ledgerUserLimit)
    .where(
      and(
        eq(ledgerUserLimit.userId, userId),
        ids.length > 0 ? notInArray(ledgerUserLimit.limitId, ids) : undefined,
      ),
    );
  if (rows.length === 0) {
    return;
  }
  await db
    .insert(ledgerUserLimit)
    .values([...rows])
    .onConflictDoUpdate({
      target: ledgerUserLimit.limitId,
      set: {
        userId: sql`excluded.user_id`,
        type: sql`excluded.type`,
        period: sql`excluded.period`,
        amount: sql`excluded.amount`,
        currency: sql`excluded.currency`,
        changedAt: sql`excluded.changed_at`,
      },
      setWhere: sql`(${ledgerUserLimit.userId}, ${ledgerUserLimit.type}, ${ledgerUserLimit.period},
          ${ledgerUserLimit.amount}, ${ledgerUserLimit.currency}, ${ledgerUserLimit.changedAt})
        IS DISTINCT FROM (excluded.user_id, excluded.type, excluded.period, excluded.amount,
          excluded.currency, excluded.changed_at)`,
    });
}
