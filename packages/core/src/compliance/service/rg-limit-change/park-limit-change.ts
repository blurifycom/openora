import { eq } from 'drizzle-orm';
import { HOUR_MS, type LimitType, type User, type ClientMeta } from '@openora/core/contracts';
import { type DrizzleTx, findOneOrThrow } from '@openora/core/server';
import { userLimit } from '../../schema/index.js';
import type { UserLimit } from '../../schema/index.js';
import { toDbCurrency, limitChangeCurrencies } from '../rg-limit/to-limit-dto.js';
import type { RgSelfDeps } from '../rg-self-service/deps.js';
import { LimitNotFoundError } from '../shared/shared.errors.js';

export async function parkLimitChange(
  deps: RgSelfDeps,
  tx: DrizzleTx,
  {
    existing,
    kind,
    target,
  }: {
    existing: UserLimit;
    kind: 'increase' | 'removal';
    target: { amount: string | null; minutes: number | null; currency: string | null };
  },
): Promise<UserLimit> {
  const now = new Date();
  const effectiveAt = new Date(now.getTime() + deps.config.limitIncreaseCooldownHours * HOUR_MS);
  const expiresAt = new Date(
    effectiveAt.getTime() + deps.config.limitChangeConfirmationWindowHours * HOUR_MS,
  );
  return findOneOrThrow(
    await tx
      .update(userLimit)
      .set({
        pendingKind: kind,
        pendingAmount: target.amount,
        pendingMinutes: target.minutes,
        pendingCurrency:
          target.currency === null
            ? null
            : toDbCurrency(existing.type as LimitType, target.currency),
        pendingRequestedAt: now,
        pendingEffectiveAt: effectiveAt,
        pendingExpiresAt: expiresAt,
      })
      .where(eq(userLimit.id, existing.id))
      .returning(),
    new LimitNotFoundError(existing.id),
  );
}

export function emitLimitChangeRequested(
  deps: RgSelfDeps,
  tx: DrizzleTx,
  {
    userId,
    playerId,
    previous,
    row,
    meta,
  }: {
    userId: User['id'];
    playerId: string | null;
    previous: UserLimit;
    row: UserLimit;
    meta?: ClientMeta;
  },
): Promise<void> {
  return deps.events.emitInTransaction(tx, 'rg.limit.change_requested', {
    userId,
    playerId,
    actorId: userId,
    limitId: row.id,
    type: row.type,
    period: row.period,
    kind: row.pendingKind as 'increase' | 'removal',
    previousAmount: previous.amount,
    previousMinutes: previous.minutes,
    requestedAmount: row.pendingAmount,
    requestedMinutes: row.pendingMinutes,
    ...limitChangeCurrencies(row),
    effectiveAt: (row.pendingEffectiveAt ?? new Date()).toISOString(),
    expiresAt: (row.pendingExpiresAt ?? new Date()).toISOString(),
    initiatedBy: 'player',
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
}
