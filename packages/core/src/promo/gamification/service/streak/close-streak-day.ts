import { lt, sql, and, gt } from 'drizzle-orm';
import { promoStreakRoundWager, promoStreakConfig, promoPlayerStreak } from '../../schema/index.js';
import { yesterdayOf } from '../shared/yesterday-of.js';
import type { StreakServiceDeps } from '../shared/deps.js';

export async function closeStreakDay(deps: StreakServiceDeps, now: Date): Promise<number> {
  const yesterday = yesterdayOf(now);
  await deps.drizzle.db
    .delete(promoStreakRoundWager)
    .where(lt(promoStreakRoundWager.day, yesterday));
  return deps.drizzle.db.transaction(async (tx) => {
    const [config] = await tx
      .select({ enabled: promoStreakConfig.enabled })
      .from(promoStreakConfig)
      .for('share');
    const disabled = !config?.enabled;
    const result = await tx
      .update(promoPlayerStreak)
      .set({
        current: 0,
        ...(disabled ? { lastQualifyingDay: null } : {}),
        updatedAt: sql`now()`,
      })
      .where(
        and(
          gt(promoPlayerStreak.current, 0),
          disabled
            ? undefined
            : sql`(${promoPlayerStreak.lastQualifyingDay} is null or ${promoPlayerStreak.lastQualifyingDay} < ${yesterday}::date)`,
        ),
      );
    const reset = result.rowCount ?? 0;
    if (disabled && reset > 0) {
      await deps.audit.recordInTransaction(tx, {
        actorType: 'system',
        action: 'promo.streak.runs_reset',
        resourceType: 'promo_player_streak',
        resourceId: null,
        before: { enabled: false },
        after: { reason: 'streak_disabled', reset, closedDay: yesterday },
      });
    }
    return reset;
  });
}
