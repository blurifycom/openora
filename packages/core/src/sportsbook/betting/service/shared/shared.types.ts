import type { SportsbookDebtCause, Uuid, WalletCorrectionDebitType } from '@openora/core/contracts';
import type { AdminCaller } from '@openora/core/server';
import type { SportsbookPlayerDebtRow } from '../../schema/index.js';

export type DebtChange = {
  before: SportsbookPlayerDebtRow | undefined;
  debt: SportsbookPlayerDebtRow;
  cause: SportsbookDebtCause;
  amount: string;
  holdActive: boolean;
  actor: AdminCaller | null;
  reason?: string;
  voided?: { shortfallId: string; refunded: string };
};

export type DebtMove = { transactionId: Uuid; amount: string; type: WalletCorrectionDebitType };
