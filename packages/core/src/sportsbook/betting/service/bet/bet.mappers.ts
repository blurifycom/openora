import type {
  SportsbookBet,
  AdminSportsbookBet,
  SportsbookBetTransaction,
} from '../../contract/index.js';
import type { SportsbookBetRow, SportsbookBetTransactionRow } from '../../schema/index.js';
import type { SportsbookLedgerApplied } from '@openora/core/contracts';

export function toBet(row: SportsbookBetRow): SportsbookBet {
  return {
    id: row.id,
    provider: row.provider,
    providerBetId: row.providerBetId,
    currency: row.currency,
    status: row.status,
    result: row.result,
    stake: row.stake,
    potentialPayout: row.potentialPayout,
    payoutTotal: row.payoutTotal,
    version: row.version,
    legs: row.legs,
    lastLegStartsAt: row.lastLegStartsAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    settledAt: row.settledAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
  };
}

export function toAdminBet(row: SportsbookBetRow): AdminSportsbookBet {
  return {
    ...toBet(row),
    userId: row.userId,
    sessionId: row.sessionId,
    cashStake: row.cashStake,
    voidPayout: row.voidPayout,
    maxLossRefund: row.maxLossRefund,
    promotionType: row.promotionType,
    promotionId: row.promotionId,
    promotionFunder: row.promotionFunder,
    promotionPotential: row.promotionPotential,
    promotionPaid: row.promotionPaid,
  };
}

export function toTransaction(row: SportsbookBetTransactionRow): SportsbookBetTransaction {
  return {
    id: row.id,
    providerTxId: row.providerTxId,
    kind: row.kind,
    amount: row.amount,
    potentialPayout: row.potentialPayout,
    legs: row.legs,
    promotionPotential: row.promotionPotential,
    betVersion: row.betVersion,
    result: row.result,
    cancelReason: row.cancelReason,
    promotionAmount: row.promotionAmount,
    walletTransactionIds: row.walletTransactionIds,
    balanceAfter: row.balanceAfter,
    createdAt: row.createdAt.toISOString(),
  };
}

export function appliedOutcome(bet: SportsbookBetRow, balance: string): SportsbookLedgerApplied {
  return {
    status: 'applied',
    betId: bet.id,
    betStatus: bet.status,
    betVersion: bet.version,
    balance,
    currency: bet.currency,
  };
}

export function betEvent({
  bet,
  providerTxId,
  playerId,
}: {
  bet: SportsbookBetRow;
  providerTxId: SportsbookBetTransactionRow['providerTxId'];
  playerId: string | null;
}) {
  return {
    auditRecorded: true as const,
    betId: bet.id,
    userId: bet.userId,
    playerId,
    provider: bet.provider,
    providerBetId: bet.providerBetId,
    providerTxId,
    currency: bet.currency,
    version: bet.version,
  };
}
