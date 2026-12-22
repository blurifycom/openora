import type { SubmittedRankTier } from '../../contract/index.js';
import { RankLadderMismatchError } from './rank.errors.js';

export function assertKnownTiers(known: ReadonlySet<string>, tiers: readonly SubmittedRankTier[]) {
  const unknown = tiers.flatMap((tier) =>
    tier.id !== undefined && !known.has(tier.id) ? [tier.id] : [],
  );
  if (unknown.length > 0) {
    throw new RankLadderMismatchError(`unknown ${unknown.join(', ')}`);
  }
}
