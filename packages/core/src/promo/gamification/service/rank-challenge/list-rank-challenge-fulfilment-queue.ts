import { and, isNotNull, isNull, desc } from 'drizzle-orm';
import type { RankChallengeClaim } from '../../contract/index.js';
import { promoRankChallengeClaim } from '../../schema/index.js';
import { withUsernames } from '../shared/with-usernames.js';
import type { RankChallengeAdminDeps } from './rank-challenge.types.js';
import { claimsQuery } from './claims-query.js';
import { toClaim } from './rank-challenge.mappers.js';

export async function listRankChallengeFulfilmentQueue(
  deps: RankChallengeAdminDeps,
): Promise<RankChallengeClaim[]> {
  const rows = await claimsQuery(deps.drizzle.db)
    .where(
      and(
        isNotNull(promoRankChallengeClaim.physicalItem),
        isNull(promoRankChallengeClaim.physicalFulfilledAt),
      ),
    )
    .orderBy(desc(promoRankChallengeClaim.claimedAt));
  return (await withUsernames(deps.identity, rows)).map(toClaim);
}
