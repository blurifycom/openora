import { and, eq, desc } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { RgExclusion } from '../../contract/index.js';
import { rgExclusion } from '../../schema/index.js';
import type { RgDeps } from '../rg-limit/deps.js';
import type { DrizzleTx } from '@openora/core/server';
import { toExclusionDto } from './to-exclusion-dto.js';

export async function getActiveExclusions(
  deps: RgDeps,
  userId: User['id'],
  tx?: unknown,
): Promise<{ coolingOff: RgExclusion | null; selfExclusion: RgExclusion | null }> {
  const now = new Date();
  const db = (tx as DrizzleTx | undefined) ?? deps.drizzle.db;
  const query = db
    .select()
    .from(rgExclusion)
    .where(and(eq(rgExclusion.userId, userId), eq(rgExclusion.status, 'active')))
    .orderBy(desc(rgExclusion.createdAt));
  const exclusions = tx ? await query.for('share') : await query;
  const coolingOff =
    exclusions.find((e) => e.kind === 'cooling_off' && e.expiresAt && e.expiresAt > now) ?? null;
  const selfExclusion = exclusions.find((e) => e.kind === 'self_exclusion') ?? null;
  return {
    coolingOff: coolingOff
      ? toExclusionDto(coolingOff, deps.selfExclusionReactivationDelayHours)
      : null,
    selfExclusion: selfExclusion
      ? toExclusionDto(selfExclusion, deps.selfExclusionReactivationDelayHours)
      : null,
  };
}
