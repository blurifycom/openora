import { eq, asc } from 'drizzle-orm';
import type { User, RgStandingLimit } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { userLimit, type UserLimit } from '../../schema/index.js';
import { pendingChangeStatus } from '../rg-limit-change/pending-change-status.js';

export async function readStandingLimits(
  tx: DrizzleTx,
  userId: User['id'],
  playerCurrency: string,
  now: Date,
): Promise<RgStandingLimit[]> {
  const rows = await tx
    .select({
      id: userLimit.id,
      type: userLimit.type,
      period: userLimit.period,
      amount: userLimit.amount,
      minutes: userLimit.minutes,
      currency: userLimit.currency,
      pendingKind: userLimit.pendingKind,
      pendingRequestedAt: userLimit.pendingRequestedAt,
      pendingEffectiveAt: userLimit.pendingEffectiveAt,
      pendingExpiresAt: userLimit.pendingExpiresAt,
    })
    .from(userLimit)
    .where(eq(userLimit.userId, userId))
    .orderBy(asc(userLimit.type), asc(userLimit.period));
  return rows.map((row) => toStandingLimit(row, playerCurrency, now));
}

type LimitRow = Pick<
  UserLimit,
  | 'id'
  | 'type'
  | 'period'
  | 'amount'
  | 'minutes'
  | 'currency'
  | 'pendingKind'
  | 'pendingRequestedAt'
  | 'pendingEffectiveAt'
  | 'pendingExpiresAt'
>;

function toStandingLimit(row: LimitRow, playerCurrency: string, now: Date): RgStandingLimit {
  const pending = pendingWeakening(row, now);
  if (row.type === 'session') {
    if (row.minutes === null) {
      throw new Error(`user_limit ${row.id} is a session limit without minutes`);
    }
    return { type: row.type, period: row.period, minutes: row.minutes, ...pending };
  }
  if (row.amount === null) {
    throw new Error(`user_limit ${row.id} is a money limit without an amount`);
  }
  return {
    type: row.type,
    period: row.period,
    amount: row.amount,
    currency: row.currency ?? playerCurrency,
    ...pending,
  };
}

function pendingWeakening(
  row: LimitRow,
  now: Date,
): Pick<RgStandingLimit, 'pendingKind' | 'pendingRequestedAt'> {
  const status = pendingChangeStatus(row, now);
  if (row.pendingKind === null || status === null || status === 'expired') {
    return { pendingKind: null, pendingRequestedAt: null };
  }
  return { pendingKind: row.pendingKind, pendingRequestedAt: row.pendingRequestedAt };
}
