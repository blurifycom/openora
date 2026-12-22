import { isNull, asc } from 'drizzle-orm';
import { promoRankLevelUp } from '../../schema/index.js';
import type { RankPayoutDeps } from '../shared/deps.js';
import { announceGranted } from './announce-granted.js';
import { BATCH } from './batch.js';
import type { Granted } from './rank.types.js';
import { readRewardSettings } from './read-reward-settings.js';
import { settleLevelUp } from './settle-level-up.js';

export async function settleLevelUps(deps: RankPayoutDeps): Promise<Granted[]> {
  const settings = await readRewardSettings(deps, 'levelUp');
  if (!settings) {
    return [];
  }
  const { terms, payout } = settings;
  const owed = await deps.drizzle.db
    .select({ id: promoRankLevelUp.id })
    .from(promoRankLevelUp)
    .where(isNull(promoRankLevelUp.settledAt))
    .orderBy(asc(promoRankLevelUp.reachedAt))
    .limit(BATCH);

  const granted: Granted[] = [];
  for (const { id } of owed) {
    try {
      const paid = await deps.drizzle.db.transaction(async (tx) =>
        announceGranted(deps, tx, await settleLevelUp(deps, tx, id, terms, payout)),
      );
      if (paid) {
        granted.push(paid);
      }
    } catch (err) {
      deps.logger.error({ err, levelUpId: id }, 'rank level-up payout failed');
    }
  }
  return granted;
}
