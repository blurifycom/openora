import {
  type LedgerV1WinArgs,
  type LedgerV1MoveOutcome,
  LedgerV1WinArgsSchema,
  type LedgerV1Move,
} from '@openora/core/contracts';
import { type DrizzleTx, isPositiveMoney } from '@openora/core/server';
import { answer, parseArgs, keyed } from './answer.js';
import { closeLedgerBonusRound } from './close-ledger-round.js';
import type { LedgerApiContext } from './deps.js';
import { announceRound, emitMove, emitCompleted } from './emit-move.js';
import { fingerprint, uuid, canonicalDecimal } from './fingerprint.js';
import { readLedgerBalance, assertCredited } from './ledger-balance.js';

async function settleWithoutWin(
  deps: LedgerApiContext,
  tx: DrizzleTx,
  {
    args: { providerName, userId, externalRoundId, currency, isFinal },
    roundId,
  }: { args: LedgerV1WinArgs; roundId: LedgerV1Move['roundId'] },
) {
  if (isFinal) {
    await closeLedgerBonusRound(deps, tx, {
      userId,
      currency,
      externalRoundId,
      providerNames: [providerName],
    });
  }
  return {
    transactionId: null,
    reversalTransactionId: null,
    roundId,
    balance: await readLedgerBalance(tx, userId, currency),
    currency,
  };
}

export function ledgerWin(
  deps: LedgerApiContext,
  input: LedgerV1WinArgs,
): Promise<LedgerV1MoveOutcome> {
  return answer(async () => {
    const args = parseArgs(LedgerV1WinArgsSchema, input);
    const { providerName, providerRefId, userId, gameId, externalRoundId, currency } = args;
    const print = fingerprint([
      'win',
      providerName,
      uuid(userId),
      uuid(gameId),
      externalRoundId,
      currency,
      canonicalDecimal(args.amount),
      args.isFinal ?? false,
    ]);
    const playerId = await deps.deps.identityReader.getPlayerIdByUserIdSafe(userId);
    const providerRef = { providerName, providerRefId, externalRoundId };

    return keyed(deps, { key: providerRef, operation: 'win', print, lockRefs: [] }, async (tx) => {
      const round = await deps.deps.gamingCommands().accumulateExternalRound(tx, {
        gameId,
        userId,
        currency,
        externalRoundId,
        winDelta: args.amount,
        ...(args.isFinal ? { isFinal: true } : {}),
      });
      await announceRound(deps, tx, { round, userId, playerId });
      const recorded = { userId, amount: args.amount };
      if (!isPositiveMoney(args.amount)) {
        const move = await settleWithoutWin(deps, tx, { args, roundId: round.roundId });
        return { ...recorded, move };
      }
      const credit = await deps.deps.walletCommands.credit(tx, {
        userId,
        amount: args.amount,
        currency,
        type: 'win',
        allowNewCurrency: true,
        providerRef,
        ...(args.isFinal ? { closesRound: true } : {}),
      });
      const moved = assertCredited(credit, round.roundId, currency);
      await emitMove(deps, tx, {
        userId,
        playerId,
        amount: args.amount,
        currency,
        transactionId: moved.transactionId,
        type: 'win',
        direction: 'credit',
      });
      await emitCompleted(deps, tx, { userId, currency, completed: moved.completed ?? [] });
      return {
        ...recorded,
        move: {
          transactionId: moved.transactionId,
          reversalTransactionId: null,
          roundId: round.roundId,
          balance: moved.newBalance,
          currency,
        },
      };
    });
  });
}
