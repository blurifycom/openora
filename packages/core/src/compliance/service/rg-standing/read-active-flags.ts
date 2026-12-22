import { and, eq, asc } from 'drizzle-orm';
import { type User, type RgStandingFlag, LimitTypeSchema } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { rgFlag } from '../../schema/index.js';

export async function readActiveFlags(
  tx: DrizzleTx,
  userId: User['id'],
): Promise<RgStandingFlag[]> {
  const rows = await tx
    .select({
      flagType: rgFlag.flagType,
      limitType: rgFlag.limitType,
      flaggedAt: rgFlag.flaggedAt,
    })
    .from(rgFlag)
    .where(and(eq(rgFlag.userId, userId), eq(rgFlag.status, 'active')))
    .orderBy(asc(rgFlag.flaggedAt));
  return rows.map((row) => ({
    ...row,
    limitType: LimitTypeSchema.safeParse(row.limitType).data ?? null,
  }));
}
