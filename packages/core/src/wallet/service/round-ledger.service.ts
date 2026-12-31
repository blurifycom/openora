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
import { and, asc, eq, isNotNull, ne, or, sql } from 'drizzle-orm';
import { walletTransaction, type WalletTransaction } from '../schema/index.js';

export class ReversalRefused extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

export type RoundRef = WalletProviderRef & { externalRoundId: string };
type RoundTotals = Pick<BonusRoundLedger, 'staked' | 'reversedBefore'>;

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

const isStake = and(eq(walletTransaction.type, 'bet'), eq(walletTransaction.direction, 'debit'));
const isRefund = and(
  eq(walletTransaction.type, 'bet_reversal'),
  eq(walletTransaction.direction, 'credit'),
);

export async function roundTotalsBefore(
  txn: DrizzleDb,
  row: WalletTransaction,
  round: RoundRef,
): Promise<RoundTotals> {
  const t = walletTransaction;
  const [totals] = await txn
    .select({
      staked: sql<string>`coalesce(sum(${t.amount}) filter (where ${isStake}), 0)`,
      reversedBefore: sql<string>`coalesce(sum(${t.amount}) filter (where ${isRefund}), 0)`,
    })
    .from(t)
    .where(and(roundRows(row, round), ne(t.id, row.id)));
  return totals ?? { staked: '0', reversedBefore: '0' };
}

export async function betsToReverse(
  txn: DrizzleDb,
  reversal: WalletTransaction,
  round: RoundRef,
): Promise<Pick<BonusRoundLedger, 'namedBet' | 'bets' | 'refunds'>> {
  const t = walletTransaction;
  const named = reversal.reversedTransactionId;
  if (named) {
    const [namedBet] = await txn
      .select({ transactionId: t.id, amount: t.amount, placedAt: t.createdAt })
      .from(t)
      .where(and(roundRows(reversal, round), isStake, eq(t.id, named)));
    return { namedBet };
  }
  const moves = await txn
    .select({
      type: t.type,
      transactionId: t.id,
      amount: t.amount,
      placedAt: t.createdAt,
      reversedTransactionId: t.reversedTransactionId,
      outstandingAfter: sql<string>`(sum(case when ${isStake} then ${t.amount} else -${t.amount} end) over (order by ${t.createdAt}))::text`,
    })
    .from(t)
    .where(and(roundRows(reversal, round), ne(t.id, reversal.id), or(isStake, isRefund)))
    .orderBy(asc(t.createdAt), asc(t.id));
  return {
    bets: moves.filter(({ type }) => type === 'bet'),
    refunds: moves.filter(({ type }) => type === 'bet_reversal'),
  };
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
