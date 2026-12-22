import type { WalletCreditArgs } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import type { WalletTransaction } from '../../schema/index.js';
import { auditSignificantAmount } from '../ledger-row/write-ledger-row.js';
import type { WalletCommandsDeps } from './deps.js';

export async function auditCredit(
  deps: WalletCommandsDeps,
  txn: DrizzleDb,
  {
    args: { userId, amount, type },
    currency,
    ledgerRow,
    realShare,
    balance,
  }: {
    args: WalletCreditArgs;
    currency: string;
    ledgerRow: WalletTransaction;
    realShare: string;
    balance: { before: string; after: string };
  },
): Promise<void> {
  if (type === 'win') {
    await auditSignificantAmount(deps, txn, {
      action: 'wallet.large_win.recorded',
      userId,
      ledgerRow,
      balance,
    });
  }
  if (type === 'bet_reversal' || type === 'fee_refund') {
    await deps.audit.recordInTransaction(txn, {
      actorType: 'system',
      action: type === 'bet_reversal' ? 'wallet.bet.reversed' : 'wallet.fee.refunded',
      resourceType: 'wallet_transaction',
      resourceId: ledgerRow.id,
      before: { balance: balance.before },
      after: {
        userId,
        amount,
        currency,
        credited: realShare,
        balance: balance.after,
        providerName: ledgerRow.providerName,
        providerRefId: ledgerRow.providerRefId,
        externalRoundId: ledgerRow.externalRoundId,
      },
    });
  }
}
