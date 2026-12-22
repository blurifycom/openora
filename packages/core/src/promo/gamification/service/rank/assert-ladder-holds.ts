import { moneyCompare } from '@openora/core/server';
import { RankLadderInvalidError } from './rank.errors.js';

export function assertLadderHolds(tiers: readonly { wagerThreshold: string }[]) {
  const [lowest, ...rest] = tiers;
  if (!lowest) {
    throw new RankLadderInvalidError('a ladder holds at least one tier');
  }
  if (moneyCompare(lowest.wagerThreshold, '0') !== 0) {
    throw new RankLadderInvalidError(
      'the lowest tier must start at zero, so every player holds a rank',
    );
  }
  let previous = lowest;
  for (const tier of rest) {
    if (moneyCompare(tier.wagerThreshold, previous.wagerThreshold) <= 0) {
      throw new RankLadderInvalidError('each tier must ask for more than the one below it');
    }
    previous = tier;
  }
}
