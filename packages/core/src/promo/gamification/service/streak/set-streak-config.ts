import { sql, gt } from 'drizzle-orm';
import type { Uuid, ClientMeta } from '@openora/core/contracts';
import { type StreakConfig, STREAK_CURRENCY } from '../../contract/index.js';
import { promoStreakConfig, promoPlayerStreak } from '../../schema/index.js';
import type { StreakAdminDeps } from './streak.types.js';
import { STREAK_CONFIG_COLUMNS } from './streak.mappers.js';

export async function setStreakConfig(
  deps: StreakAdminDeps,
  adminId: Uuid,
  input: StreakConfig,
  meta?: Partial<ClientMeta>,
) {
  const config: StreakConfig = {
    ...input,
    eligibleProducts: [...new Set(input.eligibleProducts)],
  };
  return deps.drizzle.db.transaction(async (tx) => {
    const [before] = await tx.select(STREAK_CONFIG_COLUMNS).from(promoStreakConfig).for('update');
    await tx
      .insert(promoStreakConfig)
      .values({ ...config, currency: STREAK_CURRENCY, updatedBy: adminId })
      .onConflictDoUpdate({
        target: promoStreakConfig.singletonKey,
        set: { ...config, currency: STREAK_CURRENCY, updatedBy: adminId },
      });
    const switchedOn = config.enabled && !before?.enabled;
    const reset = switchedOn
      ? await tx
          .update(promoPlayerStreak)
          .set({ current: 0, lastQualifyingDay: null, updatedAt: sql`now()` })
          .where(gt(promoPlayerStreak.current, 0))
      : null;
    await deps.audit.recordInTransaction(tx, {
      actorId: adminId,
      actorType: 'admin',
      action: 'promo.streak_config.set',
      resourceType: 'promo_streak_config',
      resourceId: null,
      before: before ?? null,
      after: { ...config, streaksReset: reset?.rowCount ?? 0 },
      ...meta,
    });
    return config;
  });
}
