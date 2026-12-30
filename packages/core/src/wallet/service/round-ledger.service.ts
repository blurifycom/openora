import {
  WALLET_BET_ALREADY_REVERSED,
  WALLET_REVERSAL_UNMATCHED,
  type BonusRoundBet,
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
import { and, asc, eq, isNotNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { walletTransaction, type WalletTransaction } from '../schema/index.js';

export class ReversalRefused extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

export type RoundRef = WalletProviderRef & { externalRoundId: string };
type RoundTotals = Pick<BonusRoundLedger, 'staked' | 'reversedBefore' | 'refunds'>;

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

type LedgerBet = { transactionId: string; amount: string; at: string };

const roundBetOf = ({ transactionId, amount, at }: LedgerBet): BonusRoundBet => ({
  transactionId,
  amount,
  placedAt: new Date(at),
});

export async function roundTotalsBefore(
  txn: DrizzleDb,
  row: WalletTransaction,
  round: RoundRef,
): Promise<RoundTotals> {
  const t = walletTransaction;
  const named = alias(walletTransaction, 'named_bet');
  const isStake = and(eq(t.type, 'bet'), eq(t.direction, 'debit'));
  const isRefund = and(eq(t.type, 'bet_reversal'), eq(t.direction, 'credit'));
  const moves = txn
    .select({
      id: t.id,
      type: t.type,
      amount: t.amount,
      createdAt: t.createdAt,
      outstandingAfter:
        sql<string>`sum(case when ${isStake} then ${t.amount} else -${t.amount} end) over (order by ${t.createdAt})`.as(
          'outstanding_after',
        ),
      reversedBet:
        sql`case when ${named.id} is not null then json_build_object('transactionId', ${named.id}, 'amount', ${named.amount}::text, 'at', ${named.createdAt}) end`.as(
          'reversed_bet',
        ),
    })
    .from(t)
    .leftJoin(named, eq(named.id, t.reversedTransactionId))
    .where(and(roundRows(row, round), ne(t.id, row.id), or(isStake, isRefund)))
    .as('moves');
  const [totals] = await txn
    .select({
      staked: sql<string>`coalesce(sum(${moves.amount}) filter (where ${moves.type} = 'bet'), 0)`,
      reversedBefore: sql<string>`coalesce(sum(${moves.amount}) filter (where ${moves.type} = 'bet_reversal'), 0)`,
      refunds: sql<
        (LedgerBet & { outstandingAfter: string; reversedBet: LedgerBet | null })[]
      >`coalesce(json_agg(json_build_object('transactionId', ${moves.id}, 'amount', ${moves.amount}::text, 'at', ${moves.createdAt}, 'outstandingAfter', ${moves.outstandingAfter}::text, 'reversedBet', ${moves.reversedBet}) order by ${moves.createdAt}, ${moves.id}) filter (where ${moves.type} = 'bet_reversal'), '[]')`,
    })
    .from(moves);
  if (!totals) {
    return { staked: '0', reversedBefore: '0' };
  }
  return {
    ...totals,
    refunds: totals.refunds.map(({ outstandingAfter, reversedBet, ...refund }) => ({
      ...roundBetOf(refund),
      outstandingAfter,
      reversedBet: reversedBet && roundBetOf(reversedBet),
    })),
  };
}

export async function betsToReverse(
  txn: DrizzleDb,
  reversal: WalletTransaction,
  round: RoundRef,
): Promise<Pick<BonusRoundLedger, 'namedBet' | 'bets'>> {
  const t = walletTransaction;
  const named = reversal.reversedTransactionId;
  const bets = await txn
    .select({ transactionId: t.id, amount: t.amount, placedAt: t.createdAt })
    .from(t)
    .where(
      and(
        roundRows(reversal, round),
        eq(t.type, 'bet'),
        eq(t.direction, 'debit'),
        named ? eq(t.id, named) : undefined,
      ),
    )
    .orderBy(asc(t.createdAt), asc(t.id));
  return named ? { namedBet: bets[0] } : { bets };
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
