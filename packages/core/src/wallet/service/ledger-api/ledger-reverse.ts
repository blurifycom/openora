import { eq, and } from 'drizzle-orm';
import {
  type LedgerV1ReverseArgs,
  type LedgerV1MoveOutcome,
  LedgerV1ReverseArgsSchema,
  type Uuid,
  type GamingAccumulateExternalRoundArgs,
  type LedgerV1BetArgs,
  type LedgerV1Move,
} from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { walletTransaction, wallet } from '../../schema/index.js';
import { providerRefCondition } from '../shared/provider-ref-condition.js';
import { answer, parseArgs, keyed } from './answer.js';
import { type LedgerApiContext, ledgerApiLogger } from './deps.js';
import { announceRound, emitMove, emitCompleted } from './emit-move.js';
import { isReversed, holdsProviderRef, findRequest, type LedgerKey } from './find-request.js';
import { reverseFingerprint } from './fingerprint.js';
import { assertCredited } from './ledger-balance.js';
import { LedgerApiRefusal } from './ledger-api.errors.js';

export function ledgerReverse(
  deps: LedgerApiContext,
  input: LedgerV1ReverseArgs,
): Promise<LedgerV1MoveOutcome> {
  return answer(async () => {
    const args = parseArgs(LedgerV1ReverseArgsSchema, input);
    const { providerName, providerRefId, userId, gameId, targetRefId } = args;
    const print = reverseFingerprint(args);
    const playerId = await deps.deps.identityReader.getPlayerIdByUserIdSafe(userId);

    return keyed(
      deps,
      {
        key: { providerName, providerRefId },
        operation: 'reverse',
        print,
        lockRefs: [targetRefId],
      },
      async (tx) => {
        if (await isReversed(tx, providerName, targetRefId)) {
          throw new LedgerApiRefusal('already_reversed');
        }
        const [bet] = await tx
          .select({
            id: walletTransaction.id,
            amount: walletTransaction.amount,
            currency: walletTransaction.currency,
            externalRoundId: walletTransaction.externalRoundId,
          })
          .from(walletTransaction)
          .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
          .where(
            and(
              providerRefCondition(providerName, targetRefId),
              eq(wallet.userId, userId),
              eq(walletTransaction.type, 'bet'),
              eq(walletTransaction.direction, 'debit'),
              eq(walletTransaction.status, 'completed'),
            ),
          )
          .limit(1);
        if (!bet?.externalRoundId) {
          const held = await holdsProviderRef(tx, providerName, targetRefId);
          throw new LedgerApiRefusal('bet_not_found', undefined, held ? undefined : targetRefId);
        }
        const placedHere = await findRequest(tx, {
          providerName,
          providerRefId: targetRefId,
        });
        const namedRound = placedHere ? undefined : args.externalRoundId;
        if (placedHere && args.externalRoundId && args.externalRoundId !== bet.externalRoundId) {
          ledgerApiLogger.warn(
            { providerName, providerRefId, targetRefId, named: args.externalRoundId },
            "ledger api: a reverse named another round than its bet's; using the bet's round",
          );
        }
        const reversal = await returnStake(deps, tx, {
          userId,
          playerId,
          gameId,
          round: namedRound
            ? { externalRoundId: namedRound, existingRoundOnly: true }
            : { externalRoundId: bet.externalRoundId },
          providerRef: { providerName, providerRefId, externalRoundId: bet.externalRoundId },
          betTransactionId: bet.id,
          amount: bet.amount,
          currency: bet.currency,
        });
        return {
          move: { ...reversal, reversalTransactionId: null },
          targetRefId,
          userId,
          amount: bet.amount,
        };
      },
    );
  });
}

export async function returnStake(
  deps: LedgerApiContext,
  tx: DrizzleTx,
  args: {
    userId: Uuid;
    playerId: string | null;
    gameId: Uuid;
    round: Pick<GamingAccumulateExternalRoundArgs, 'externalRoundId' | 'existingRoundOnly'>;
    providerRef: LedgerKey & { externalRoundId: LedgerV1BetArgs['externalRoundId'] };
    betTransactionId: Uuid;
    amount: string;
    currency: string;
  },
): Promise<Omit<LedgerV1Move, 'reversalTransactionId'>> {
  const { userId, playerId, amount, currency, providerRef } = args;
  const round = await deps.deps.gamingCommands().accumulateExternalRound(tx, {
    gameId: args.gameId,
    userId,
    currency,
    ...args.round,
    betDelta: `-${amount}`,
  });
  await announceRound(deps, tx, { round, userId, playerId });
  const credit = await deps.deps.walletCommands.credit(tx, {
    userId,
    amount,
    currency,
    type: 'bet_reversal',
    allowNewCurrency: true,
    providerRef,
    reversesTransactionId: args.betTransactionId,
  });
  const moved = assertCredited(credit, round.roundId, currency);
  await emitMove(deps, tx, {
    userId,
    playerId,
    amount,
    currency,
    transactionId: moved.transactionId,
    type: 'bet_reversal',
    direction: 'credit',
  });
  await emitCompleted(deps, tx, { userId, currency, completed: moved.completed ?? [] });
  return {
    transactionId: moved.transactionId,
    roundId: round.roundId,
    balance: moved.newBalance,
    currency,
  };
}
