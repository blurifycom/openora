import type { Uuid } from '@openora/core/contracts';

import type { RankChallengeAdminLadder } from '../../contract/index.js';

export type UnnamedLadder = Omit<RankChallengeAdminLadder, 'tiers'> & {
  tiers: Omit<RankChallengeAdminLadder['tiers'][number], 'winnerUsername'>[];
};

export type RankChallengeWon = {
  userId: Uuid;
  tierId: Uuid;
  tierKey: string;
  tierName: string;
  cashAmount: string | null;
  physicalItem: string | null;
  currency: string;
  transactionId: string | null;
};
