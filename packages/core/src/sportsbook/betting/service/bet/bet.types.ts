import {
  type IdentityReader,
  type WalletReader,
  SportsbookReserveArgsSchema,
  SportsbookConfirmArgsSchema,
  SportsbookCancelArgsSchema,
  SportsbookSettleArgsSchema,
  SportsbookReopenArgsSchema,
  type WalletTransactionType,
  type SportsbookConfirmArgs,
  type SportsbookCancelArgs,
  type SportsbookSettleArgs,
  type SportsbookReopenArgs,
  type SportsbookLedgerOutcome,
  type User,
  type AuditWritePort,
  type LedgerPlayEligibilityPort,
  type WalletCommands,
  type ExchangeRateReader,
  type WagerTrackingCommands,
  type SportsbookProvider,
} from '@openora/core/contracts';
import type { DrizzleService, DrizzleTx, EventBus } from '@openora/core/server';
import * as z from 'zod';
import type { SportsbookBetRow } from '../../schema/index.js';
import type { ConfigDeps } from '../config/config.types.js';
import type { DebtChange } from '../shared/shared.types.js';
import type { DebtDeps } from '../debt/debt.types.js';
import type { SportsbookSessionDeps } from '../session/session.types.js';

export type ReserveArgs = z.output<typeof SportsbookReserveArgsSchema>;

export type ConfirmArgs = z.output<typeof SportsbookConfirmArgsSchema>;

export type CancelArgs = z.output<typeof SportsbookCancelArgsSchema>;

export type SettleArgs = z.output<typeof SportsbookSettleArgsSchema>;

export type ReopenArgs = z.output<typeof SportsbookReopenArgsSchema>;

export type BetKey = Pick<ConfirmArgs, 'provider' | 'providerBetId'>;

export type TxKey = Pick<ConfirmArgs, 'provider' | 'providerTxId'>;

export type WalletMove = {
  transactionId: string;
  amount: string;
  currency: string;
  type: WalletTransactionType;
  direction: 'credit' | 'debit';
};

export type StepHook = (tx: DrizzleTx, bet: SportsbookBetRow) => Promise<void>;

export type LedgerStep =
  | { kind: 'confirm'; args: SportsbookConfirmArgs }
  | { kind: 'cancel'; args: SportsbookCancelArgs }
  | { kind: 'settle'; args: SportsbookSettleArgs }
  | { kind: 'reopen'; args: SportsbookReopenArgs };

export type LedgerResult = {
  outcome: SportsbookLedgerOutcome;
  userId?: User['id'];
  moves?: WalletMove[];
  announce?: (playerId: string | null) => Promise<void>;
  debt?: DebtChange;
};

export type BetTopic =
  | 'sportsbook.bet.placed'
  | 'sportsbook.bet.accepted'
  | 'sportsbook.bet.cancelled'
  | 'sportsbook.bet.settled'
  | 'sportsbook.bet.reopened';

export type LedgerDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  audit: AuditWritePort;
  config: ConfigDeps;
  sessions: SportsbookSessionDeps;
  debts: DebtDeps;
  playEligibility: LedgerPlayEligibilityPort;
  identity: IdentityReader;
  wallet: WalletCommands;
  walletReader: WalletReader;
  rates?: ExchangeRateReader | undefined;
  wagerTracking?: WagerTrackingCommands | undefined;
};

export type AlignDeps = {
  drizzle: DrizzleService;
  ledger: LedgerDeps;
  audit: AuditWritePort;
  provider: SportsbookProvider | undefined;
};

export type BetQueryDeps = {
  drizzle: DrizzleService;
  identity: IdentityReader;
  walletReader: WalletReader;
};

export type BetsFindDeps = {
  drizzle: DrizzleService;
  identity: IdentityReader;
};
