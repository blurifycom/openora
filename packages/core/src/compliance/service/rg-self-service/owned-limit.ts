import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { type DrizzleTx, findOneOrThrow, assertOwnership } from '@openora/core/server';
import { userLimit } from '../../schema/index.js';
import type { LimitRow } from '../rg-limit/rg-limit.types.js';
import { LimitNotFoundError, LimitOwnershipError } from '../shared/shared.errors.js';
import type { RgSelfDeps } from './deps.js';

export function pinnedToLimit(row: LimitRow) {
  return and(
    eq(userLimit.id, row.id),
    isNotNull(userLimit.pendingKind),
    row.pendingRequestedAt === null
      ? isNull(userLimit.pendingRequestedAt)
      : eq(userLimit.pendingRequestedAt, row.pendingRequestedAt),
  );
}

export async function rereadLimit(
  tx: DrizzleTx,
  limitId: LimitRow['id'],
  userId: User['id'],
): Promise<LimitRow> {
  return findOneOrThrow(
    await tx
      .select()
      .from(userLimit)
      .where(and(eq(userLimit.id, limitId), eq(userLimit.userId, userId))),
    new LimitNotFoundError(limitId),
  );
}

export async function ownedLimit(
  deps: RgSelfDeps,
  limitId: LimitRow['id'],
  userId: User['id'],
): Promise<LimitRow> {
  const existing = findOneOrThrow(
    await deps.drizzle.db.select().from(userLimit).where(eq(userLimit.id, limitId)),
    new LimitNotFoundError(limitId),
  );
  assertOwnership(existing.userId, userId, new LimitOwnershipError());
  return existing;
}
