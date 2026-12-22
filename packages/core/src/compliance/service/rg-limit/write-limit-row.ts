import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import type { UpsertLimitInput } from '../../contract/index.js';
import { userLimit } from '../../schema/index.js';
import { LimitNotFoundError } from '../shared/shared.errors.js';
import type { DrizzleTx } from '@openora/core/server';
import type { UserLimit } from '../../schema/index.js';
import { toDbCurrency } from './to-limit-dto.js';

export const NO_PENDING_CHANGE = {
  pendingKind: null,
  pendingAmount: null,
  pendingMinutes: null,
  pendingCurrency: null,
  pendingRequestedAt: null,
  pendingEffectiveAt: null,
  pendingExpiresAt: null,
} as const;

export async function writeLimitRow(
  tx: DrizzleTx,
  userId: User['id'],
  existing: UserLimit | undefined,
  input: Pick<UpsertLimitInput, 'type' | 'amount' | 'minutes' | 'currency' | 'period'>,
): Promise<UserLimit> {
  const currency = toDbCurrency(input.type, input.currency);
  if (existing) {
    return findOneOrThrow(
      await tx
        .update(userLimit)
        .set({
          amount: input.amount,
          minutes: input.minutes,
          currency,
          ...NO_PENDING_CHANGE,
        })
        .where(eq(userLimit.id, existing.id))
        .returning(),
      new LimitNotFoundError(userId),
    );
  }
  return findOneOrThrow(
    await tx
      .insert(userLimit)
      .values({
        userId,
        type: input.type,
        amount: input.amount,
        minutes: input.minutes,
        currency,
        period: input.period,
      })
      .returning(),
    new LimitNotFoundError(userId),
  );
}
