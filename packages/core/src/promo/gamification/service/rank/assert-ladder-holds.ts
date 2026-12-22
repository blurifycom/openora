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
  const flat = rest.some(
    (tier, index) =>
      moneyCompare(tier.wagerThreshold, (tiers[index] ?? lowest).wagerThreshold) <= 0,
  );
  if (flat) {
    throw new RankLadderInvalidError('each tier must ask for more than the one below it');
  }
}
