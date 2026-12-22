import type {
  IdentityReader,
  Uuid,
  WalletCorrectionDebitArgs,
  AuditWritePort,
  WalletCommands,
  WalletReader,
} from '@openora/core/contracts';
import type { DrizzleService, EventBus } from '@openora/core/server';
import type { SportsbookDebtAction } from '../../contract/index.js';
import type { DebtChange, DebtMove } from '../shared/shared.types.js';

export type DebtAction = {
  idempotencyKey: Uuid;
  action: SportsbookDebtAction;
  reason: string | null;
};

export type DebtCollection = {
  change: DebtChange;
  moves: DebtMove[];
  collected: string;
  newBalance: string;
};

export type CollectionSlice = Pick<WalletCorrectionDebitArgs, 'amount' | 'type' | 'providerRef'>;

export type DebtDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  audit: AuditWritePort;
  identity: IdentityReader;
  wallet: WalletCommands;
  walletReader: WalletReader;
};

export type DebtsSummaryDeps = {
  drizzle: DrizzleService;
  identity: IdentityReader;
};
