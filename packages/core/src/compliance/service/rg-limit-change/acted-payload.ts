import type { User, ClientMeta } from '@openora/core/contracts';
import type { UserLimit } from '../../schema/index.js';
import { limitChangeCurrencies } from '../rg-limit/to-limit-dto.js';

function endedPayload(userId: User['id'], playerId: string | null, row: UserLimit) {
  return {
    userId,
    playerId,
    limitId: row.id,
    type: row.type,
    period: row.period,
    kind: row.pendingKind as 'increase' | 'removal',
    previousAmount: row.amount,
    previousMinutes: row.minutes,
    requestedAmount: row.pendingAmount,
    requestedMinutes: row.pendingMinutes,
    ...limitChangeCurrencies(row),
  };
}

export function actedPayload(
  userId: User['id'],
  playerId: string | null,
  row: UserLimit,
  meta?: ClientMeta,
) {
  return {
    ...endedPayload(userId, playerId, row),
    actorId: userId,
    initiatedBy: 'player' as const,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  };
}

export function lapsedPayload(userId: User['id'], playerId: string | null, row: UserLimit) {
  return {
    ...endedPayload(userId, playerId, row),
    expiresAt: (row.pendingExpiresAt ?? new Date()).toISOString(),
  };
}
