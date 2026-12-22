import { and, eq, sql } from 'drizzle-orm';
import type { User, LimitType } from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import { userLimit } from '../../schema/index.js';
import { requireLimitCurrency } from './require-limit-currency.js';
import { LimitTwinCurrencyError } from './rg-limit.errors.js';
import type { DrizzleTx } from '@openora/core/server';
import type { UserLimit } from '../../schema/index.js';
import type { ResolvedLimitRow } from './rg-limit.types.js';

export async function readLimitSlot(
  tx: DrizzleTx,
  userId: User['id'],
  type: LimitType,
  period: UserLimit['period'],
): Promise<UserLimit | undefined> {
  const [row] = await tx
    .select()
    .from(userLimit)
    .where(
      and(eq(userLimit.userId, userId), eq(userLimit.type, type), eq(userLimit.period, period)),
    )
    .orderBy(sql`${userLimit.currency} asc nulls first`, userLimit.id)
    .limit(1);
  return row;
}

export async function comparableLimit(
  tx: DrizzleTx,
  row: UserLimit,
): Promise<ResolvedLimitRow | null> {
  if (row.currency !== null) {
    return requireLimitCurrency(row);
  }
  const [owner] = await tx
    .select({ currency: player.currency })
    .from(player)
    .where(eq(player.userId, row.userId));
  return owner ? { ...row, currency: owner.currency } : null;
}

export async function assertNoTwinIn(
  tx: DrizzleTx,
  row: UserLimit,
  currency: string,
): Promise<void> {
  const [twin] = await tx
    .select({ id: userLimit.id })
    .from(userLimit)
    .where(
      and(
        eq(userLimit.userId, row.userId),
        eq(userLimit.type, row.type),
        eq(userLimit.period, row.period),
        eq(userLimit.currency, currency),
      ),
    )
    .limit(1);
  if (twin) {
    throw new LimitTwinCurrencyError(currency);
  }
}
