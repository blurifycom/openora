import { HOUR_MS } from '@openora/core/contracts';
import { serializeRow } from '@openora/core/server';
import { rgExclusion } from '../../schema/index.js';

type ExclusionRow = typeof rgExclusion.$inferSelect;

export function reactivatableAt(expiresAt: Date, delayHours: number): Date {
  return new Date(expiresAt.getTime() + delayHours * HOUR_MS);
}

export function toExclusionDto(row: ExclusionRow, reactivationDelayHours: number) {
  return {
    ...serializeRow(row, {
      dateFields: ['startsAt', 'expiresAt', 'liftedAt', 'createdAt', 'updatedAt'],
    }),
    reactivatableAt:
      row.kind === 'self_exclusion' && !row.isPermanent && row.expiresAt !== null
        ? reactivatableAt(row.expiresAt, reactivationDelayHours).toISOString()
        : null,
  };
}
