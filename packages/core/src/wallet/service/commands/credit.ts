import {
  type AddTurnoverRequirementArgs,
  type AddTurnoverRequirementResult,
  TurnoverDisabledError,
  type WalletCreditArgs,
  type WalletCreditOutcome,
} from '@openora/core/contracts';
import { type DrizzleDb, moneySubtract } from '@openora/core/server';
import { balanceKey } from '../shared/balance-key.js';
import { readWalletBalance } from '../shared/read-wallet-balance.js';
import { addRequirement } from '../turnover/add-requirement.js';
import { admitCredit } from './admit-credit.js';
import { applyCredit } from './apply-credit.js';
import { auditCredit } from './audit-credit.js';
import { ReversalRefused } from './commands.errors.js';
import { convertAll } from './convert-all.js';
import type { WalletCommandsDeps } from './deps.js';
import { grantCreditAsBonus } from './grant-credit-as-bonus.js';

export async function addTurnoverRequirement(
  deps: WalletCommandsDeps,
  tx: unknown,
  args: AddTurnoverRequirementArgs,
): Promise<AddTurnoverRequirementResult> {
  if (!deps.ports.turnover) {
    throw new TurnoverDisabledError();
  }
  return addRequirement(deps.ports.turnover(), tx, args);
}

export function credit(
  deps: WalletCommandsDeps,
  tx: unknown,
  args: WalletCreditArgs,
): Promise<WalletCreditOutcome> {
  return args.type === 'bet_reversal' || args.type === 'fee_refund'
    ? (tx as DrizzleDb).transaction((t) => creditIn(deps, t, args))
    : creditIn(deps, tx as DrizzleDb, args);
}

async function creditIn(
  deps: WalletCommandsDeps,
  txn: DrizzleDb,
  args: WalletCreditArgs,
): Promise<WalletCreditOutcome> {
  const admitted = await admitCredit(deps, txn, args);
  if (!admitted.ok) {
    return admitted;
  }
  const { row, cashTransfer, bonusSource } = admitted;
  const creditRow = { ...row, currency: balanceKey(args.currency) };
  if (bonusSource !== null) {
    return grantCreditAsBonus(deps, txn, { args, walletId: row.id, source: bonusSource });
  }

  const move = await txn
    .transaction((sp) => applyCredit(deps, sp, { args, creditRow, cashTransfer }))
    .catch((err: unknown) => {
      if (err instanceof ReversalRefused) {
        return { refused: err.reason };
      }
      throw err;
    });
  if ('replayedId' in move) {
    return {
      ok: true,
      moved: false,
      newBalance: await readWalletBalance(txn, row.id, balanceKey(args.currency)),
      replayedTransactionId: move.replayedId,
    };
  }
  if ('refused' in move) {
    return { ok: false, reason: move.refused };
  }
  const { ledgerRow, realShare, newBalance: creditedBalance, completed } = move;
  await auditCredit(deps, txn, {
    args,
    currency: creditRow.currency,
    ledgerRow,
    realShare,
    balance: { before: moneySubtract(creditedBalance, realShare), after: creditedBalance },
  });

  const newBalance = await convertAll(deps, txn, {
    debitRow: creditRow,
    completed,
    balance: creditedBalance,
  });
  return {
    ok: true,
    moved: true,
    transactionId: ledgerRow.id,
    newBalance,
    ...(completed.length > 0 ? { completed } : {}),
  };
}
