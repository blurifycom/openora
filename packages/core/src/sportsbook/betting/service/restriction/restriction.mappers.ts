import type { User } from '@openora/core/contracts';
import type { SportsbookRestriction } from '../../contract/index.js';
import type { RestrictionRow } from './restriction.types.js';

export function toRestriction(
  userId: User['id'],
  row: RestrictionRow | undefined,
): SportsbookRestriction {
  return {
    userId,
    restricted: row !== undefined,
    reason: row?.reason ?? null,
    createdAt: row?.createdAt.toISOString() ?? null,
  };
}
