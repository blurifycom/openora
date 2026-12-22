import {
  type LedgerV1BetArgs,
  type LedgerV1MoveOutcome,
  LedgerV1BetArgsSchema,
  type LedgerV1Move,
} from '@openora/core/contracts';
import { isPositiveMoney } from '@openora/core/server';
import { answer, parseArgs, keyed } from './answer.js';
import type { LedgerApiContext } from './deps.js';
import { announceRound, emitDebit } from './emit-move.js';
import { isReversed, findRequest, storeRequest } from './find-request.js';
import { fingerprint, uuid, canonicalDecimal, reverseFingerprint } from './fingerprint.js';
import { LedgerApiRefusal, WalletLevelReplay } from './ledger-api.errors.js';
import { returnStake } from './ledger-reverse.js';

export function ledgerBet(
  deps: LedgerApiContext,
  input: LedgerV1BetArgs,
): Promise<LedgerV1MoveOutcome> {
  return answer(async () => {
    const args = parseArgs(LedgerV1BetArgsSchema, input);
    if (!isPositiveMoney(args.amount)) {
      throw new LedgerApiRefusal('invalid_amount');
    }
    const { providerName, providerRefId, userId, gameId, externalRoundId, currency } = args;
    const wager = args.wager;
    const print = fingerprint([
      'bet',
      providerName,
      uuid(userId),
      uuid(gameId),
      externalRoundId,
      currency,
      canonicalDecimal(args.amount),
      args.reverseRef ?? null,
      wager?.product ?? null,
      canonicalDecimal(wager?.rtp),
      wager?.categorySlug ?? null,
      wager?.providerGameKey ?? null,
    ]);
    const playerId = await deps.deps.identityReader.getPlayerIdByUserIdSafe(userId);
    const providerRef = { providerName, providerRefId, externalRoundId };
    const lockRefs = args.reverseRef === undefined ? [] : [args.reverseRef];

    return keyed(deps, { key: providerRef, operation: 'bet', print, lockRefs }, async (tx) => {
      const reverseKey =
        args.reverseRef === undefined
          ? undefined
          : { providerName, providerRefId: args.reverseRef };
      if (await isReversed(tx, providerName, providerRefId)) {
        throw new LedgerApiRefusal('already_reversed');
      }
      if (reverseKey && (await findRequest(tx, reverseKey))) {
        throw new LedgerApiRefusal('fingerprint_mismatch');
      }
      const round = await deps.deps.gamingCommands().accumulateExternalRound(tx, {
        gameId,
        userId,
        currency,
        externalRoundId,
        betDelta: args.amount,
        wager: { product: wager?.product ?? null, rtp: wager?.rtp ?? null },
      });
      if (round.wager.product === null) {
        throw new LedgerApiRefusal('unknown_product');
      }
      await announceRound(deps, tx, { round, userId, playerId });
      const debit = await deps.deps.walletCommands.debit(tx, {
        userId,
        amount: args.amount,
        currency,
        type: 'bet',
        context: {
          provider: providerName,
          product: round.wager.product,
          gameId,
          ...(round.wager.rtp === null ? {} : { rtp: round.wager.rtp }),
          ...(wager?.categorySlug === undefined ? {} : { categorySlug: wager.categorySlug }),
          ...(wager?.providerGameKey === undefined
            ? {}
            : { providerGameKey: wager.providerGameKey }),
        },
        providerRef,
      });
      if (!debit.ok) {
        throw new LedgerApiRefusal('insufficient_funds', debit.available);
      }
      if (!debit.moved) {
        throw new WalletLevelReplay({
          transactionId: debit.replayedTransactionId ?? null,
          reversalTransactionId: null,
          roundId: round.roundId,
          balance: debit.newBalance,
          currency: debit.currency,
        });
      }
      await emitDebit(deps, tx, { userId, playerId, amount: args.amount, debit });
      const move: LedgerV1Move = {
        transactionId: debit.transactionId,
        reversalTransactionId: null,
        roundId: round.roundId,
        balance: debit.newBalance,
        currency: debit.currency,
      };
      const recorded = { userId, amount: args.amount };
      if (!reverseKey) {
        return { move, ...recorded };
      }

      const reversal = await returnStake(deps, tx, {
        userId,
        playerId,
        gameId,
        round: { externalRoundId },
        providerRef: { ...reverseKey, externalRoundId },
        betTransactionId: debit.transactionId,
        amount: args.amount,
        currency: debit.currency,
      });
      await storeRequest(tx, reverseKey, {
        operation: 'reverse',
        fingerprint: reverseFingerprint({
          providerName,
          userId,
          gameId,
          targetRefId: providerRefId,
        }),
        targetRefId: providerRefId,
        response: { ...reversal, reversalTransactionId: null },
        ...recorded,
      });
      return {
        ...recorded,
        move: {
          ...move,
          reversalTransactionId: reversal.transactionId,
          balance: reversal.balance,
        },
      };
    });
  });
}
