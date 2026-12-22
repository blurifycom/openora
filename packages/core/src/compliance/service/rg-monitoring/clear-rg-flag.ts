import { and, eq, isNull } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { rgFlag } from '../../schema/index.js';
import type { RgMonitorDeps } from './deps.js';

export async function clearRgFlag(
  deps: RgMonitorDeps,
  userId: User['id'],
  flagType: (typeof rgFlag.$inferSelect)['flagType'],
  limitType: string | null,
): Promise<void> {
  await deps.drizzle.db
    .update(rgFlag)
    .set({ status: 'cleared', clearedAt: new Date() })
    .where(
      and(
        eq(rgFlag.userId, userId),
        eq(rgFlag.flagType, flagType),
        eq(rgFlag.status, 'active'),
        limitType === null ? isNull(rgFlag.limitType) : eq(rgFlag.limitType, limitType),
      ),
    );
}
