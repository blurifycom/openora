import type { DrizzleDb, DrizzleTx } from '@openora/core/server';

import type { Uuid, ClientMeta, RakebackBasis, RakebackPayout } from '@openora/core/contracts';

import type { RakebackCurrencyAmount } from '../../contract/index.js';

export type RakebackSettings = { basis: RakebackBasis; payout: RakebackPayout };

export type RakebackRate =
  | { mode: 'ranked'; ratePercent: string; upliftPercent: string }
  | { mode: 'unranked'; ratePercent: string };

export type RakebackPaid = RakebackCurrencyAmount & {
  transactionId: string | null;
};

export type RakebackClaimed = { userId: Uuid; claimId: Uuid; paid: RakebackPaid[] };

export type VoidRakebackArgs = {
  adminId: Uuid;
  accrualId: Uuid;
  reason: string;
  meta?: Partial<ClientMeta>;
};

export type Db = DrizzleDb | DrizzleTx;
