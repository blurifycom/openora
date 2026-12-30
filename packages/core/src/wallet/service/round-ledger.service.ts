import {
  WALLET_BET_ALREADY_REVERSED,
  WALLET_REVERSAL_UNMATCHED,
  type BonusRoundLedger,
  type WalletCorrectionDebitType,
  type WalletProviderRef,
} from '@openora/core/contracts';
import {
  isPositiveMoney,
  moneyAdd,
  moneyCompare,
  moneySubtract,
  type DrizzleDb,
} from '@openora/core/server';
import { and, asc, eq, isNotNull, isNull, ne, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { walletTransaction, type WalletTransaction } from '../schema/index.js';

export class ReversalRefused extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

export type RoundRef = WalletProviderRef & { externalRoundId: string };
type RoundTotals = Pick<BonusRoundLedger, 'staked' | 'reversedBefore' | 'reversedAt'>;

function roundRows(row: Pick<WalletTransaction, 'walletId' | 'currency'>, round: RoundRef) {
  const t = walletTransaction;
  return and(
    eq(t.walletId, row.walletId),
    eq(t.providerName, round.providerName),
    eq(t.externalRoundId, round.externalRoundId),
    eq(t.currency, row.currency),
    eq(t.status, 'completed'),
  );
}

export function assertRoundCovers({ staked, reversedBefore }: RoundTotals, amount: string): void {
  if (!isPositiveMoney(staked)) {
    throw new ReversalRefused(WALLET_REVERSAL_UNMATCHED);
  }
  if (moneyCompare(moneyAdd(reversedBefore, amount), staked) > 0) {
    throw new ReversalRefused(WALLET_BET_ALREADY_REVERSED);
  }
}

export async function roundTotalsBefore(
  txn: DrizzleDb,
  row: WalletTransaction,
  round: RoundRef,
): Promise<RoundTotals> {
  const t = walletTransaction;
  const [totals] = await txn
    .select({
      staked: sql<string>`coalesce(sum(${t.amount}) filter (where ${t.type} = 'bet' and ${t.direction} = 'debit'), 0)`,
      reversedBefore: sql<string>`coalesce(sum(${t.amount}) filter (where ${t.type} = 'bet_reversal' and ${t.direction} = 'credit'), 0)`,
      reversedAt: sql<
        string[]
      >`coalesce(json_agg(${t.createdAt}) filter (where ${t.type} = 'bet_reversal' and ${t.direction} = 'credit'), '[]')`,
    })
    .from(t)
    .where(and(roundRows(row, round), ne(t.id, row.id)));
  if (!totals) {
    return { staked: '0', reversedBefore: '0' };
  }
  return { ...totals, reversedAt: totals.reversedAt.map((at) => new Date(at)) };
}

export async function reversedBets(
  txn: DrizzleDb,
  reversal: WalletTransaction,
  round: RoundRef,
): Promise<Pick<BonusRoundLedger, 'namedBet' | 'sameAmountBets' | 'sameAmountRefunds'>> {
  const t = walletTransaction;
  const naming = alias(t, 'naming');
  const named = reversal.reversedTransactionId;
  const move = { transactionId: t.id, amount: t.amount, placedAt: t.createdAt };
  const bets = await txn
    .select(move)
    .from(t)
    .where(
      and(
        roundRows(reversal, round),
        eq(t.type, 'bet'),
        eq(t.direction, 'debit'),
        named
          ? eq(t.id, named)
          : and(
              eq(t.amount, reversal.amount),
              notExists(
                txn
                  .select({ id: naming.id })
                  .from(naming)
                  .where(eq(naming.reversedTransactionId, t.id)),
              ),
            ),
      ),
    )
    .orderBy(asc(t.createdAt), asc(t.id));
  if (named) {
    return { namedBet: bets[0] };
  }
  const refunds = await txn
    .select(move)
    .from(t)
    .where(
      and(
        roundRows(reversal, round),
        eq(t.type, 'bet_reversal'),
        eq(t.direction, 'credit'),
        eq(t.amount, reversal.amount),
        isNull(t.reversedTransactionId),
        ne(t.id, reversal.id),
      ),
    )
    .orderBy(asc(t.createdAt), asc(t.id));
  return { sameAmountBets: bets, sameAmountRefunds: refunds };
}

export async function roundCorrectable(
  txn: DrizzleDb,
  row: Pick<WalletTransaction, 'walletId' | 'currency'>,
  type: WalletCorrectionDebitType,
  round: RoundRef,
): Promise<string> {
  const paid = type === 'win_reversal' ? 'win' : 'bet_reversal';
  const t = walletTransaction;
  const [totals] = await txn
    .select({
      paid: sql<string>`coalesce(sum(coalesce(${t.realShare}, ${t.amount})) filter (where ${t.type} = ${paid} and ${t.direction} = 'credit'), 0)`,
      taken: sql<string>`coalesce(sum(${t.amount}) filter (where ${t.type} = ${type} and ${t.direction} = 'debit' and ${isNotNull(t.correctionRequestedAmount)}), 0)`,
    })
    .from(t)
    .where(roundRows(row, round));
  return moneySubtract(totals?.paid ?? '0', totals?.taken ?? '0');
}
