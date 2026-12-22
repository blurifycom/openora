import type { StreakConfig } from '../../contract/index.js';
import { promoStreakConfig } from '../../schema/index.js';
import type { StreakAdminDeps } from './streak.types.js';
import { StreakConfigNotSetError } from './streak.errors.js';
import { STREAK_CONFIG_COLUMNS } from './streak.mappers.js';

export async function getStreakConfig(deps: StreakAdminDeps): Promise<StreakConfig> {
  const [config] = await deps.drizzle.db.select(STREAK_CONFIG_COLUMNS).from(promoStreakConfig);
  if (!config) {
    throw new StreakConfigNotSetError('global');
  }
  return config;
}
