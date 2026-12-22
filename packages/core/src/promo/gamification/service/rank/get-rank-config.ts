import type { RankConfig } from '../../contract/index.js';
import { promoRankConfig } from '../../schema/index.js';
import type { RankAdminDeps } from './rank.types.js';
import { RankConfigNotSetError } from './rank.errors.js';
import { RANK_CONFIG_COLUMNS } from './rank.mappers.js';

export async function getRankConfig(deps: RankAdminDeps): Promise<RankConfig> {
  const [config] = await deps.drizzle.db.select(RANK_CONFIG_COLUMNS).from(promoRankConfig);
  if (!config) {
    throw new RankConfigNotSetError('global');
  }
  return config;
}
