import type { RankConfig } from '../../contract/index.js';
import { promoRankConfig } from '../../schema/index.js';
import type { RankAdminDeps } from '../shared/deps.js';
import { RankConfigNotSetError } from './rank.errors.js';
import { CONFIG_COLUMNS } from './rank.mappers.js';

export async function getRankConfig(deps: RankAdminDeps): Promise<RankConfig> {
  const [config] = await deps.drizzle.db.select(CONFIG_COLUMNS).from(promoRankConfig);
  if (!config) {
    throw new RankConfigNotSetError('global');
  }
  return config;
}
