import { and, eq, isNull, sql } from 'drizzle-orm';
import { type GameRoundRow, gameRound } from '../../schema/index.js';
import type { GamingDeps } from '../shared/deps.js';
import { emitRoundBonusCompletions } from './emit-round-bonus-completions.js';
import { INTERNAL_ROUND_PROVIDER } from './internal-round-provider.js';
import { StakeRefundFailedError } from './round.errors.js';

export type StakedRound = Pick<GameRoundRow, 'id' | 'userId' | 'currency' | 'betAmount'> & {
  stakeTransactionId: string;
};

export async function cancelRefusedRound(
  deps: GamingDeps,
  { id: roundId, userId, currency, betAmount, stakeTransactionId }: StakedRound,
): Promise<{ cancelled: boolean }> {
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);

  return deps.drizzle.db.transaction(async (tx) => {
    const [cancelled] = await tx
      .update(gameRound)
      .set({
        status: 'cancelled',
        endedAt: new Date(),
        betAmount: '0',
        reversedAmount: sql`${gameRound.reversedAmount} + ${gameRound.betAmount}`,
      })
      .where(
        and(
          eq(gameRound.id, roundId),
          eq(gameRound.status, 'active'),
          isNull(gameRound.launchHandledAt),
        ),
      )
      .returning({ id: gameRound.id });
    if (!cancelled) {
      return { cancelled: false };
    }
    const refund = await deps.walletCommands.credit(tx, {
      userId,
      amount: betAmount,
      currency,
      type: 'bet_reversal',
      allowNewCurrency: true,
      closesRound: true,
      providerRef: {
        providerName: INTERNAL_ROUND_PROVIDER,
        providerRefId: `bet_reversal:${roundId}`,
        externalRoundId: roundId,
      },
      reversesTransactionId: stakeTransactionId,
    });
    if (!refund.ok) {
      throw new StakeRefundFailedError(roundId, refund.reason);
    }
    if (refund.moved) {
      await deps.events.emitInTransaction(tx, 'wallet.balance.changed', {
        userId,
        playerId,
        amount: betAmount,
        currency,
        transactionId: refund.transactionId,
        type: 'bet_reversal',
        direction: 'credit',
      });
      await emitRoundBonusCompletions(deps, tx, { userId, currency }, refund.completed);
    }
    await deps.events.emitInTransaction(tx, 'gaming.round.ended', { roundId, userId, playerId });
    return { cancelled: true };
  });
}
