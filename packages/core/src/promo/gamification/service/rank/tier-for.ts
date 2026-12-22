import { moneyCompare } from '@openora/core/server';
import type { LadderRung } from './rank.types.js';

export const tierFor = <T extends LadderRung>(ladder: readonly T[], lifetime: string) =>
  ladder.filter((tier) => moneyCompare(tier.wagerThreshold, lifetime) <= 0).at(-1);
