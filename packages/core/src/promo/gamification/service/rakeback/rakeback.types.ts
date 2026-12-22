import type {
  ExchangeRateReader,
  AuditWritePort,
  WalletCommands,
  LedgerPlayEligibilityPort,
  RgExclusionReader,
  IdentityReader,
  RankPeriodicBasis,
  Uuid,
  ClientMeta,
  RakebackBasis,
  RakebackPayout,
} from '@openora/core/contracts';
import type { DrizzleService, EventBus, DrizzleDb, DrizzleTx } from '@openora/core/server';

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

export type RakebackDeps = {
  getWallet: () => WalletCommands | undefined;
  logger: { warn: (context: object, message: string) => void };
  audit: Pick<AuditWritePort, 'recordManyInTransaction'>;
  settings: RakebackSettings;
  periodicBasis: RankPeriodicBasis;
};

export type RakebackClaimDeps = {
  drizzle: DrizzleService;
  wallet: WalletCommands | undefined;
  eligibility: LedgerPlayEligibilityPort | undefined;
  exclusions: RgExclusionReader | undefined;
  rates: ExchangeRateReader;
  referenceCurrency: string;
  claimMinimum: string;
  audit: AuditWritePort;
  events: EventBus | undefined;
  logger: { info: (context: object, message: string) => void };
  identity: IdentityReader;
};

export type RakebackLiabilityDeps = {
  drizzle: DrizzleService;
};

export type RakebackAdminDeps = {
  drizzle: DrizzleService;
  rates: ExchangeRateReader;
  audit: AuditWritePort;
  referenceCurrency: string;
};
