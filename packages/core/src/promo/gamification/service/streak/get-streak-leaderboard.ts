import { gt, desc, eq, sql } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { StreakLeaderboard } from '../../contract/index.js';
import { promoPlayerStreak } from '../../schema/index.js';
import { withUsernames } from '../shared/with-usernames.js';
import type { StreakServiceDeps } from './streak.types.js';

export async function getStreakLeaderboard(
  deps: StreakServiceDeps,
  userId: Uuid,
): Promise<StreakLeaderboard> {
  const top = await withUsernames(
    deps.identity,
    await deps.drizzle.db
      .select({ userId: promoPlayerStreak.userId, streak: promoPlayerStreak.current })
      .from(promoPlayerStreak)
      .where(gt(promoPlayerStreak.current, 0))
      .orderBy(desc(promoPlayerStreak.current))
      .limit(5),
  );

  if (top.some((row) => row.userId === userId)) {
    return { top, ownPosition: top.findIndex((row) => row.userId === userId) + 1 };
  }
  const [own] = await deps.drizzle.db
    .select({ current: promoPlayerStreak.current })
    .from(promoPlayerStreak)
    .where(eq(promoPlayerStreak.userId, userId));
  if (!own || own.current <= 0) {
    return { top, ownPosition: null };
  }
  const [{ ahead }] = await deps.drizzle.db
    .select({ ahead: sql<number>`count(*)::int` })
    .from(promoPlayerStreak)
    .where(gt(promoPlayerStreak.current, own.current));
  return { top, ownPosition: ahead + 1 };
}
