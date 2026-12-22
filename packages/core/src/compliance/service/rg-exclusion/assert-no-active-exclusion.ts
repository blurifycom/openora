import { eq, gt, and } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { RgExclusion } from '../../contract/index.js';
import { rgExclusion } from '../../schema/index.js';
import type { DrizzleTx } from '@openora/core/server';
import { ActiveExclusionError } from './rg-exclusion.errors.js';

export async function assertNoActiveExclusion(
  tx: DrizzleTx,
  userId: User['id'],
  kind: RgExclusion['kind'],
) {
  const [existing] = await tx
    .select({ id: rgExclusion.id })
    .from(rgExclusion)
    .where(
      and(
        eq(rgExclusion.userId, userId),
        eq(rgExclusion.kind, kind),
        eq(rgExclusion.status, 'active'),
        kind === 'cooling_off' ? gt(rgExclusion.expiresAt, new Date()) : undefined,
      ),
    )
    .limit(1);
  if (existing) {
    throw new ActiveExclusionError();
  }
}
