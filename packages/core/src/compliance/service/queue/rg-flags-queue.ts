import { type LimitType, LimitTypeSchema, HOUR_MS } from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import { count, eq, desc, asc, gte, and } from '@openora/core/server/orm';
import type { RgFlagsQueueInput, RgFlagsQueue } from '../../contract/index.js';
import { rgFlag } from '../../schema/index.js';
import type { ComplianceQueueDeps } from './deps.js';
import { hoursBetween } from './hours-between.js';

const RECENT_FLAG_DAYS = 7;

const limitTypeOf = (value: string | null): LimitType | null =>
  LimitTypeSchema.safeParse(value).data ?? null;

export async function rgFlagsQueue(
  deps: ComplianceQueueDeps,
  { flagType, limit }: RgFlagsQueueInput,
  now: Date = new Date(),
): Promise<RgFlagsQueue> {
  const db = deps.drizzle.db;
  const since = new Date(now.getTime() - RECENT_FLAG_DAYS * 24 * HOUR_MS);
  const [byType, recent, oldest] = await Promise.all([
    db
      .select({ flagType: rgFlag.flagType, count: count() })
      .from(rgFlag)
      .where(eq(rgFlag.status, 'active'))
      .groupBy(rgFlag.flagType)
      .orderBy(desc(count()), asc(rgFlag.flagType)),
    db.select({ count: count() }).from(rgFlag).where(gte(rgFlag.flaggedAt, since)),
    db
      .select({
        flagId: rgFlag.id,
        playerId: player.id,
        flagType: rgFlag.flagType,
        limitType: rgFlag.limitType,
        flaggedAt: rgFlag.flaggedAt,
      })
      .from(rgFlag)
      .leftJoin(player, eq(player.userId, rgFlag.userId))
      .where(and(eq(rgFlag.status, 'active'), flagType ? eq(rgFlag.flagType, flagType) : undefined))
      .orderBy(asc(rgFlag.flaggedAt), asc(rgFlag.id))
      .limit(limit),
  ]);
  return {
    activeCount: byType.reduce((sum, row) => sum + row.count, 0),
    activeByType: byType,
    flaggedLast7Days: recent[0]?.count ?? 0,
    oldest: oldest.map((row) => ({
      flagId: row.flagId,
      playerId: row.playerId,
      flagType: row.flagType,
      limitType: limitTypeOf(row.limitType),
      flaggedAt: row.flaggedAt.toISOString(),
      waitHours: hoursBetween(row.flaggedAt, now),
    })),
  };
}
