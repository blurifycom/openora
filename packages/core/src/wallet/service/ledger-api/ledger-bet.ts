import {
  type LedgerV1BetArgs,
  type LedgerV1MoveOutcome,
  LedgerV1BetArgsSchema,
  type LedgerV1Move,
} from '@openora/core/contracts';
import { type DrizzleTx, isPositiveMoney } from '@openora/core/server';
import { answer, parseArgs, keyed } from './answer.js';
import type { LedgerApiContext } from './deps.js';
import { announceRound, emitDebit } from './emit-move.js';
import { isReversed, findRequest, storeRequest, type LedgerKey } from './find-request.js';
import { fingerprint, uuid, canonicalDecimal, reverseFingerprint } from './fingerprint.js';
import { LedgerApiRefusal, WalletLevelReplay } from './ledger-api.errors.js';
import { returnStake } from './ledger-reverse.js';

function parseBet(input: LedgerV1BetArgs): LedgerV1BetArgs {
  const args = parseArgs(LedgerV1BetArgsSchema, input);
  if (!isPositiveMoney(args.amount)) {
    throw new LedgerApiRefusal('invalid_amount');
  }
  return args;
}

function betFingerprint(args: LedgerV1BetArgs): string {
  const { providerName, userId, gameId, externalRoundId, currency, wager } = args;
  return fingerprint([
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
}

async function assertBetOpen(
  tx: DrizzleTx,
  { providerName, providerRefId }: LedgerV1BetArgs,
  reverseKey: LedgerKey | undefined,
): Promise<void> {
  if (await isReversed(tx, providerName, providerRefId)) {
    throw new LedgerApiRefusal('already_reversed');
  }
  if (reverseKey && (await findRequest(tx, reverseKey))) {
    throw new LedgerApiRefusal('fingerprint_mismatch');
  }
}

async function takeStake(
  deps: LedgerApiContext,
  tx: DrizzleTx,
  { args, playerId }: { args: LedgerV1BetArgs; playerId: string | null },
) {
  const { providerName, providerRefId, userId, gameId, externalRoundId, currency, wager } = args;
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
      ...(wager?.providerGameKey === undefined ? {} : { providerGameKey: wager.providerGameKey }),
    },
    providerRef: { providerName, providerRefId, externalRoundId },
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
  return {
    transactionId: debit.transactionId,
    reversalTransactionId: null,
    roundId: round.roundId,
    balance: debit.newBalance,
    currency: debit.currency,
  } satisfies LedgerV1Move;
}

async function reverseOnPlacement(
  deps: LedgerApiContext,
  tx: DrizzleTx,
  {
    args: { providerName, providerRefId, userId, gameId, externalRoundId, amount },
    playerId,
    reverseKey,
    move,
  }: {
    args: LedgerV1BetArgs;
    playerId: string | null;
    reverseKey: LedgerKey;
    move: Awaited<ReturnType<typeof takeStake>>;
  },
) {
  const recorded = { userId, amount };
  const reversal = await returnStake(deps, tx, {
    userId,
    playerId,
    gameId,
    round: { externalRoundId },
    providerRef: { ...reverseKey, externalRoundId },
    betTransactionId: move.transactionId,
    amount,
    currency: move.currency,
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
}

export function ledgerBet(
  deps: LedgerApiContext,
  input: LedgerV1BetArgs,
): Promise<LedgerV1MoveOutcome> {
  return answer(async () => {
    const args = parseBet(input);
    const { providerName, providerRefId, userId, externalRoundId, reverseRef } = args;
    const print = betFingerprint(args);
    const playerId = await deps.deps.identityReader.getPlayerIdByUserIdSafe(userId);
    const key = { providerName, providerRefId, externalRoundId };
    const lockRefs = reverseRef === undefined ? [] : [reverseRef];

    return keyed(deps, { key, operation: 'bet', print, lockRefs }, async (tx) => {
      const reverseKey =
        reverseRef === undefined ? undefined : { providerName, providerRefId: reverseRef };
      await assertBetOpen(tx, args, reverseKey);
      const move = await takeStake(deps, tx, { args, playerId });
      if (!reverseKey) {
        return { move, userId, amount: args.amount };
      }
      return reverseOnPlacement(deps, tx, { args, playerId, reverseKey, move });
    });
  });
}
