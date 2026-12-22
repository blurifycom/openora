import { and, isNotNull, lte, inArray } from 'drizzle-orm';
import { userLimit } from '../../schema/index.js';
import { limitChangeCurrencies } from '../rg-limit/to-limit-dto.js';
import { NO_PENDING_CHANGE } from '../rg-limit/write-limit-row.js';
import type { RgSelfDeps } from '../rg-self-service/deps.js';
import { publishMyLimits } from './publish-my-limits.js';

export async function expireStaleLimitChanges(deps: RgSelfDeps): Promise<void> {
  const now = new Date();
  const candidates = await deps.drizzle.db
    .select()
    .from(userLimit)
    .where(and(isNotNull(userLimit.pendingKind), lte(userLimit.pendingExpiresAt, now)));
  if (candidates.length === 0) {
    return;
  }
  const playerIds = await deps.identityReader.getPlayerIdsByUserIdsSafe(
    candidates.map((c) => c.userId),
  );
  await deps.drizzle.db.transaction(async (tx) => {
    const cleared = await tx
      .update(userLimit)
      .set(NO_PENDING_CHANGE)
      .where(
        and(
          inArray(
            userLimit.id,
            candidates.map((c) => c.id),
          ),
          isNotNull(userLimit.pendingKind),
          lte(userLimit.pendingExpiresAt, now),
        ),
      )
      .returning({ id: userLimit.id });
    const clearedIds = new Set(cleared.map((r) => r.id));
    for (const row of candidates) {
      if (!clearedIds.has(row.id)) {
        continue;
      }
      await deps.events.emitInTransaction(tx, 'rg.limit.change_expired', {
        userId: row.userId,
        playerId: playerIds.get(row.userId) ?? null,
        limitId: row.id,
        type: row.type,
        period: row.period,
        kind: row.pendingKind as 'increase' | 'removal',
        previousAmount: row.amount,
        previousMinutes: row.minutes,
        requestedAmount: row.pendingAmount,
        requestedMinutes: row.pendingMinutes,
        ...limitChangeCurrencies(row),
        expiresAt: (row.pendingExpiresAt ?? now).toISOString(),
      });
    }
    const users = [
      ...new Set(candidates.filter((row) => clearedIds.has(row.id)).map((row) => row.userId)),
    ].toSorted();
    for (const userId of users) {
      await publishMyLimits(deps, tx, userId);
    }
  });
}
