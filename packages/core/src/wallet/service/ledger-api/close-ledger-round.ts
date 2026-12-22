import { eq, and, isNotNull } from 'drizzle-orm';
import {
  type LedgerV1CloseRoundArgs,
  type LedgerV1CloseRoundOutcome,
  LedgerV1CloseRoundArgsSchema,
  type Uuid,
} from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { walletTransaction, wallet } from '../../schema/index.js';
import { answer } from './answer.js';
import type { LedgerApiContext } from './deps.js';
import { announceRound, emitCompleted } from './emit-move.js';

export function closeLedgerRound(
  deps: LedgerApiContext,
  input: LedgerV1CloseRoundArgs,
): Promise<LedgerV1CloseRoundOutcome> {
  return answer(async () => {
    const args = LedgerV1CloseRoundArgsSchema.parse(input);
    const playerId = await deps.deps.identityReader.getPlayerIdByUserIdSafe(args.userId);
    return deps.deps.drizzle.db.transaction(async (tx) => {
      const round = await deps.deps
        .gamingCommands()
        .accumulateExternalRound(tx, { ...args, isFinal: true });
      await announceRound(deps, tx, { round, userId: args.userId, playerId });
      await closeLedgerBonusRound(deps, tx, {
        userId: args.userId,
        currency: args.currency,
        externalRoundId: args.externalRoundId,
        providerNames: await betProviders(tx, args.userId, args.externalRoundId),
      });
      return {
        status: 'closed' as const,
        roundId: round.roundId,
        betAmount: round.betAmount,
        winAmount: round.winAmount,
      };
    });
  });
}

async function betProviders(
  tx: DrizzleTx,
  userId: Uuid,
  externalRoundId: LedgerV1CloseRoundArgs['externalRoundId'],
): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ providerName: walletTransaction.providerName })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.externalRoundId, externalRoundId),
        eq(walletTransaction.type, 'bet'),
        eq(walletTransaction.direction, 'debit'),
        isNotNull(walletTransaction.providerName),
      ),
    );
  return rows.flatMap((row) => (row.providerName ? [row.providerName] : []));
}

export async function closeLedgerBonusRound(
  deps: LedgerApiContext,
  tx: DrizzleTx,
  {
    userId,
    currency,
    externalRoundId,
    providerNames,
  }: {
    userId: Uuid;
    currency: string;
    externalRoundId: LedgerV1CloseRoundArgs['externalRoundId'];
    providerNames: readonly string[];
  },
): Promise<void> {
  for (const providerName of providerNames) {
    const closed = await deps.deps.walletCommands.closeRound?.(tx, {
      userId,
      currency,
      providerRef: { providerName, externalRoundId },
    });
    await emitCompleted(deps, tx, { userId, currency, completed: closed?.completed ?? [] });
  }
}
