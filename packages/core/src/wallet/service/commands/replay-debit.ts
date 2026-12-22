import type { WalletDebitOutcome, WalletProviderRef } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import type { Wallet, WalletTransaction } from '../../schema/index.js';
import { balanceKey } from '../shared/balance-key.js';
import { readWalletBalance } from '../shared/read-wallet-balance.js';
import { type LedgerRequest, assertReplayMatches } from './assert-replay-matches.js';

export async function replayDebit(
  txn: DrizzleDb,
  {
    stored,
    ref,
    asked,
    debitRow,
    available,
  }: {
    stored: WalletTransaction;
    ref: WalletProviderRef;
    asked: LedgerRequest;
    debitRow: Wallet & { currency: string };
    available: string;
  },
): Promise<WalletDebitOutcome> {
  assertReplayMatches(stored, asked, ref);
  const storedCurrency = balanceKey(stored.currency);
  return {
    ok: true,
    moved: false,
    newBalance:
      storedCurrency === debitRow.currency
        ? available
        : await readWalletBalance(txn, debitRow.id, storedCurrency),
    currency: storedCurrency,
    replayedTransactionId: stored.id,
  };
}
