import type {
  GamingAccumulateExternalRoundOutcome,
  Uuid,
  WalletDebitOutcome,
  BonusCompletion,
  WalletTransactionType,
  DomainEventName,
  DomainEventPayload,
} from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { LedgerApiContext } from './deps.js';

export async function announceRound(
  deps: LedgerApiContext,
  tx: DrizzleTx,
  {
    round,
    userId,
    playerId,
  }: {
    round: Pick<GamingAccumulateExternalRoundOutcome, 'roundId' | 'announce'>;
    userId: Uuid;
    playerId: string | null;
  },
): Promise<void> {
  if (round.announce) {
    await emit(deps, tx, 'gaming.round.ended', { roundId: round.roundId, userId, playerId });
  }
}

export async function emitDebit(
  deps: LedgerApiContext,
  tx: DrizzleTx,
  {
    userId,
    playerId,
    amount,
    debit,
  }: {
    userId: Uuid;
    playerId: string | null;
    amount: string;
    debit: Extract<WalletDebitOutcome, { moved: true }>;
  },
): Promise<void> {
  await emitMove(deps, tx, {
    userId,
    playerId,
    amount,
    currency: debit.currency,
    transactionId: debit.transactionId,
    type: 'bet',
    direction: 'debit',
  });
  for (const credit of debit.wagerTrackingCredits ?? []) {
    await emitMove(deps, tx, {
      userId,
      playerId,
      amount: credit.amount,
      currency: credit.currency,
      transactionId: credit.transactionId,
      type: 'cashback',
      direction: 'credit',
    });
  }
}

export async function emitCompleted(
  deps: LedgerApiContext,
  tx: DrizzleTx,
  {
    userId,
    currency,
    completed,
  }: { userId: Uuid; currency: string; completed: readonly BonusCompletion[] },
): Promise<void> {
  for (const { grantId, convertedAmount } of completed) {
    await emit(deps, tx, 'promo.bonus.completed', { userId, grantId, currency, convertedAmount });
  }
}

export function emitMove(
  deps: LedgerApiContext,
  tx: DrizzleTx,
  move: {
    userId: Uuid;
    playerId: string | null;
    amount: string;
    currency: string;
    transactionId: Uuid;
    type: WalletTransactionType;
    direction: 'credit' | 'debit';
  },
): Promise<void> {
  return emit(deps, tx, 'wallet.balance.changed', move);
}

async function emit<E extends DomainEventName>(
  deps: LedgerApiContext,
  tx: DrizzleTx,
  event: E,
  payload: DomainEventPayload<E>,
): Promise<void> {
  await deps.deps.events.emitInTransaction(tx, event, payload);
}
