import type {
  ExchangeRateReader,
  AuditWritePort,
  IdentityReader,
  Uuid,
} from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';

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

export type RankChallengeDeps = {
  drizzle: DrizzleService;
  rates: ExchangeRateReader;
  logger: { warn: (context: object, message: string) => void };
  identity: IdentityReader;
};

export type RankChallengeAdminDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  identity: IdentityReader;
};
