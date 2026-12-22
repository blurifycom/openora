import type {
  WagerProduct,
  User,
  TurnoverEntrySource,
  TurnoverCreditType,
  TurnoverStakeState,
} from '@openora/core/contracts';
import { walletTurnoverEntry, walletTurnover, walletTransaction } from '../../schema/index.js';

export type EntryRow = typeof walletTurnoverEntry.$inferSelect;

export type TurnoverRow = typeof walletTurnover.$inferSelect;

export type ProductOverrides = Partial<Record<WagerProduct, number>>;

export type NewEntry = {
  userId: User['id'];
  source: TurnoverEntrySource;
  sourceRef: string;
  currency: string;
  amount: string;
  multiplier: string;
};

export type TurnoverCredit = {
  userId: User['id'];
  kind: TurnoverCreditType;
  sourceRef: string;
  currency: string;
  amount: string;
};

export type TurnoverStakeStamp = {
  contribution: string;
  state: Exclude<TurnoverStakeState, 'reversal'>;
};

export type PendingRates = ReadonlyMap<string, string>;

type LedgerRow = typeof walletTransaction.$inferSelect;

export type TurnoverStake = {
  userId: User['id'];
  product: WagerProduct | undefined;
  currency: string;
  realPart: string;
};

export type TurnoverRound = {
  userId: User['id'];
  walletId: LedgerRow['walletId'];
  currency: string;
  providerName: string;
  externalRoundId: string;
};

export type TurnoverReversal = Omit<TurnoverRound, 'externalRoundId'> & {
  externalRoundId: string | undefined;
  ledgerRowId: LedgerRow['id'];
  amount: string;
  reversesTransactionId: LedgerRow['id'] | undefined;
};

export type RoundSums = { counted: string; deferred: string; reversed: string; staked: string };
