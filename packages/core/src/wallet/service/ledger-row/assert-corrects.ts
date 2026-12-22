import { and, eq, sql, isNotNull } from 'drizzle-orm';
import {
  WALLET_REVERSAL_UNMATCHED,
  WALLET_BET_ALREADY_REVERSED,
  WALLET_FEE_REFUND_UNMATCHED,
  WALLET_FEE_ALREADY_REFUNDED,
  type WalletProviderRef,
  type WalletCorrectionDebitType,
} from '@openora/core/contracts';
import { type DrizzleDb, moneyCompare, isPositiveMoney, moneySubtract } from '@openora/core/server';
import { type Wallet, type WalletTransaction, walletTransaction } from '../../schema/index.js';
import { ReversalRefused } from '../commands/commands.errors.js';
import { balanceKey } from '../shared/balance-key.js';

const CORRECTION_RULES = {
  bet_reversal: {
    original: 'bet',
    unmatched: WALLET_REVERSAL_UNMATCHED,
    alreadyDone: WALLET_BET_ALREADY_REVERSED,
  },
  fee_refund: {
    original: 'fee',
    unmatched: WALLET_FEE_REFUND_UNMATCHED,
    alreadyDone: WALLET_FEE_ALREADY_REFUNDED,
  },
} as const;

export async function assertCorrects(
  txn: DrizzleDb,
  walletId: Wallet['id'],
  originalId: WalletTransaction['id'],
  correction: {
    type: 'bet_reversal' | 'fee_refund';
    amount: string;
    currency: string;
    providerRef: WalletProviderRef | undefined;
  },
): Promise<void> {
  const t = walletTransaction;
  const { providerRef } = correction;
  const { original, unmatched, alreadyDone } = CORRECTION_RULES[correction.type];
  const [row] = await txn
    .select({
      amount: t.amount,
      currency: t.currency,
      providerName: t.providerName,
      externalRoundId: t.externalRoundId,
    })
    .from(t)
    .where(
      and(
        eq(t.id, originalId),
        eq(t.walletId, walletId),
        eq(t.type, original),
        eq(t.direction, 'debit'),
        eq(t.status, 'completed'),
      ),
    );
  const matches =
    row &&
    row.providerName === (providerRef?.providerName ?? null) &&
    row.externalRoundId === (providerRef?.externalRoundId ?? null) &&
    balanceKey(row.currency) === correction.currency &&
    moneyCompare(correction.amount, row.amount) <= 0;
  if (!matches) {
    throw new ReversalRefused(unmatched);
  }
  const [previous] = await txn
    .select({ providerName: t.providerName, providerRefId: t.providerRefId })
    .from(t)
    .where(eq(t.reversedTransactionId, originalId));
  const retry =
    previous?.providerName === providerRef?.providerName &&
    previous?.providerRefId === providerRef?.providerRefId;
  if (previous && !retry) {
    throw new ReversalRefused(alreadyDone);
  }
}

export async function assertRoundCovers(
  txn: DrizzleDb,
  walletId: Wallet['id'],
  currency: string,
  providerRef: WalletProviderRef & { externalRoundId: string },
): Promise<void> {
  const t = walletTransaction;
  const [round] = await txn
    .select({
      staked: sql<string>`coalesce(sum(${t.amount}) filter (where ${t.type} = 'bet' and ${t.direction} = 'debit'), 0)`,
      reversed: sql<string>`coalesce(sum(${t.amount}) filter (where ${t.type} = 'bet_reversal' and ${t.direction} = 'credit'), 0)`,
    })
    .from(t)
    .where(
      and(
        eq(t.walletId, walletId),
        eq(t.providerName, providerRef.providerName),
        eq(t.externalRoundId, providerRef.externalRoundId),
        eq(t.currency, currency),
        eq(t.status, 'completed'),
      ),
    );
  const staked = round?.staked ?? '0';
  if (!isPositiveMoney(staked)) {
    throw new ReversalRefused(WALLET_REVERSAL_UNMATCHED);
  }
  if (moneyCompare(round?.reversed ?? '0', staked) > 0) {
    throw new ReversalRefused(WALLET_BET_ALREADY_REVERSED);
  }
}

export async function roundCorrectable(
  txn: DrizzleDb,
  walletId: Wallet['id'],
  currency: string,
  type: WalletCorrectionDebitType,
  providerRef: WalletProviderRef & { externalRoundId: string },
): Promise<string> {
  const paid = type === 'win_reversal' ? 'win' : 'bet_reversal';
  const t = walletTransaction;
  const [round] = await txn
    .select({
      paid: sql<string>`coalesce(sum(coalesce(${t.realShare}, ${t.amount})) filter (where ${t.type} = ${paid} and ${t.direction} = 'credit'), 0)`,
      taken: sql<string>`coalesce(sum(${t.amount}) filter (where ${t.type} = ${type} and ${t.direction} = 'debit' and ${isNotNull(t.correctionRequestedAmount)}), 0)`,
    })
    .from(t)
    .where(
      and(
        eq(t.walletId, walletId),
        eq(t.providerName, providerRef.providerName),
        eq(t.externalRoundId, providerRef.externalRoundId),
        eq(t.currency, currency),
        eq(t.status, 'completed'),
      ),
    );
  return moneySubtract(round?.paid ?? '0', round?.taken ?? '0');
}
