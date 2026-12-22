import type { BonusCompletion, Uuid } from '@openora/core/contracts';
import { type DrizzleDb, moneyCompare, foldAsync } from '@openora/core/server';
import type { Wallet } from '../../schema/index.js';
import { writeLedgerRow } from '../ledger-row/write-ledger-row.js';
import { creditWalletBalance } from '../shared/credit-wallet-balance.js';
import { readWalletBalance } from '../shared/read-wallet-balance.js';
import { WalletBonusConversionError } from './commands.errors.js';
import type { WalletCommandsDeps } from './deps.js';

export async function convertAll(
  deps: WalletCommandsDeps,
  txn: DrizzleDb,
  {
    debitRow,
    completed,
    balance,
  }: {
    debitRow: Wallet & { currency: string };
    completed: readonly BonusCompletion[];
    balance: string;
  },
): Promise<string> {
  return foldAsync(completed, {
    seed: balance,
    step: (current, completion) =>
      moneyCompare(completion.convertedAmount, '0') > 0
        ? convertBonus(deps, txn, debitRow, completion)
        : current,
  });
}

async function convertBonus(
  deps: WalletCommandsDeps,
  txn: DrizzleDb,
  debitRow: Wallet & { currency: string },
  completed: { grantId: Uuid; convertedAmount: string },
): Promise<string> {
  const before = await readWalletBalance(txn, debitRow.id, debitRow.currency);
  const { grantId, convertedAmount } = completed;
  const [credited] = await creditWalletBalance(
    txn,
    debitRow.id,
    debitRow.currency,
    convertedAmount,
  );
  if (!credited) {
    throw new WalletBonusConversionError(debitRow.id, debitRow.currency);
  }
  await writeLedgerRow(deps, txn, {
    row: debitRow,
    type: 'bonus',
    amount: convertedAmount,
    direction: 'credit',
    balanceAfter: credited.amount,
  });
  await deps.audit.recordInTransaction(txn, {
    actorType: 'system',
    action: 'promo.bonus.converted',
    resourceType: 'promo_grant',
    resourceId: grantId,
    before: { currency: debitRow.currency, balance: before },
    after: { currency: debitRow.currency, balance: credited.amount, convertedAmount },
  });
  return credited.amount;
}
