import type { StreakConfig } from '../../contract/index.js';
import { promoStreakConfig } from '../../schema/index.js';
import type { StreakAdminDeps } from '../shared/deps.js';
import { StreakConfigNotSetError } from './streak.errors.js';
import { CONFIG_COLUMNS } from './streak.mappers.js';

export async function getStreakConfig(deps: StreakAdminDeps): Promise<StreakConfig> {
  const [config] = await deps.drizzle.db.select(CONFIG_COLUMNS).from(promoStreakConfig);
  if (!config) {
    throw new StreakConfigNotSetError('global');
  }
  return config;
}
