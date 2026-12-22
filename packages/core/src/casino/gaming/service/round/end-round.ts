import { and, eq, sql } from 'drizzle-orm';
import {
  SignedMoneyAmountSchema,
  type User,
  MoneyAmountSchema,
  type BonusCompletion,
  type GamingAccumulateExternalRoundArgs,
  type GamingAccumulateExternalRoundOutcome,
  isWagerRtp,
  GamingInvalidRtpError,
  GamingRoundOwnerMismatchError,
  GamingUnknownGameError,
} from '@openora/core/contracts';
import {
  createLogger,
  expandMoneyExponent,
  findOneOrThrow,
  isPositiveMoney,
  type DrizzleTx,
  type DrizzleDb,
  moneyCompare,
} from '@openora/core/server';
import { type GameRoundRow, gameRound } from '../../schema/index.js';
import { readLedgerGame } from '../shared/apply-ledger-games.js';
import type { GamingDeps } from '../shared/deps.js';
import {
  GameRoundNotFoundError,
  WinAmountInvalidError,
  WinCreditFailedError,
} from './round.errors.js';
import { INTERNAL_ROUND_PROVIDER } from './start-round.js';

const logger = createLogger('gaming');

const canonicalDelta = (value: string): string =>
  SignedMoneyAmountSchema.parse(
    value.startsWith('-') ? `-${expandMoneyExponent(value.slice(1))}` : expandMoneyExponent(value),
  );

async function creditRoundWin(
  deps: GamingDeps,
  tx: DrizzleTx,
  {
    userId,
    playerId,
    winAmount,
    round: { id, currency },
  }: {
    userId: User['id'];
    playerId: Awaited<ReturnType<GamingDeps['identityReader']['getPlayerIdByUserIdSafe']>>;
    winAmount: string;
    round: Pick<typeof gameRound.$inferSelect, 'id' | 'currency'>;
  },
) {
  const credited = await deps.walletCommands.credit(tx, {
    userId,
    amount: winAmount,
    currency,
    type: 'win',
    allowNewCurrency: true,
    closesRound: true,
    providerRef: {
      providerName: INTERNAL_ROUND_PROVIDER,
      providerRefId: `win:${id}`,
      externalRoundId: id,
    },
  });
  if (!credited.ok) {
    throw new WinCreditFailedError(id, credited.reason);
  }
  if (credited.moved) {
    await deps.events.emitInTransaction(tx, 'wallet.balance.changed', {
      userId,
      playerId,
      amount: winAmount,
      currency,
      transactionId: credited.transactionId,
      type: 'win',
      direction: 'credit',
    });
    await emitBonusCompletions(deps, tx, { userId, currency }, credited.completed ?? []);
  }
}

export async function endRound(
  deps: GamingDeps,
  userId: User['id'],
  roundId: GameRoundRow['id'],
): Promise<{ success: true; winAmount: string }> {
  const round = findOneOrThrow(
    await deps.drizzle.db
      .select()
      .from(gameRound)
      .where(and(eq(gameRound.id, roundId), eq(gameRound.userId, userId))),
    new GameRoundNotFoundError(roundId),
  );

  if (round.status !== 'active') {
    return { success: true, winAmount: round.winAmount };
  }

  const outcome = await deps.provider.endRound(roundId);
  const providerWinAmount = outcome?.winAmount ?? '0';
  const winAmount = expandMoneyExponent(providerWinAmount);
  if (!MoneyAmountSchema.safeParse(winAmount).success) {
    const err = new WinAmountInvalidError(roundId, providerWinAmount);
    logger.error(
      { err, roundId, providerWinAmount },
      'provider win cannot be stored, round left active',
    );
    throw err;
  }

  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);

  const paid = await deps.drizzle.db.transaction(async (tx) => {
    const settled = await tx
      .update(gameRound)
      .set({ status: 'completed', endedAt: new Date(), winAmount })
      .where(
        and(
          eq(gameRound.id, roundId),
          eq(gameRound.userId, userId),
          eq(gameRound.status, 'active'),
        ),
      )
      .returning({ id: gameRound.id });
    if (settled.length === 0) {
      return false;
    }
    if (isPositiveMoney(winAmount)) {
      await creditRoundWin(deps, tx, { userId, playerId, winAmount, round });
    } else if (deps.walletCommands.closeRound) {
      const closed = await deps.walletCommands.closeRound(tx, {
        userId,
        currency: round.currency,
        providerRef: { providerName: INTERNAL_ROUND_PROVIDER, externalRoundId: roundId },
      });
      await emitBonusCompletions(deps, tx, { userId, currency: round.currency }, closed.completed);
    }
    await deps.events.emitInTransaction(tx, 'gaming.round.ended', { roundId, userId, playerId });
    return true;
  });

  return { success: true, winAmount: paid ? winAmount : round.winAmount };
}

async function emitBonusCompletions(
  deps: GamingDeps,
  tx: DrizzleTx,
  { userId, currency }: { userId: User['id']; currency: string },
  completed: readonly BonusCompletion[],
) {
  for (const { grantId, convertedAmount } of completed) {
    await deps.events.emitInTransaction(tx, 'promo.bonus.completed', {
      userId,
      grantId,
      currency,
      convertedAmount,
    });
  }
}

async function resolveStakeWager(
  txn: DrizzleDb,
  args: GamingAccumulateExternalRoundArgs,
  betDelta: string,
) {
  const projected = await readLedgerGame(txn, args.gameId);
  if (isPositiveMoney(betDelta) && !projected) {
    const [existing] = await txn
      .select({ id: gameRound.id })
      .from(gameRound)
      .where(eq(gameRound.externalRoundId, args.externalRoundId))
      .limit(1);
    if (!existing) {
      throw new GamingUnknownGameError(args.gameId);
    }
  }
  const sent = args.wager;
  if (
    (sent?.product && projected?.product && sent.product !== projected.product) ||
    (sent?.rtp && projected?.rtp && moneyCompare(sent.rtp, projected.rtp) !== 0)
  ) {
    logger.warn(
      {
        gameId: args.gameId,
        sent,
        catalogue: { product: projected.product, rtp: projected.rtp },
      },
      'gaming: a round stake disagrees with the catalogue on product or rtp',
    );
  }
  return {
    wagerProduct: projected?.product ?? sent?.product ?? null,
    rtp: projected?.rtp ?? sent?.rtp ?? null,
  };
}

type ReturnedRound = Pick<
  typeof gameRound.$inferSelect,
  'id' | 'betAmount' | 'winAmount' | 'wagerProduct' | 'rtp'
> & { announce: boolean };
const toOutcome = (row: ReturnedRound): GamingAccumulateExternalRoundOutcome => ({
  roundId: row.id,
  betAmount: row.betAmount,
  winAmount: row.winAmount,
  wager: { product: row.wagerProduct, rtp: row.rtp },
  announce: row.announce,
});

export async function accumulateExternalRound(
  tx: unknown,
  args: GamingAccumulateExternalRoundArgs,
): Promise<GamingAccumulateExternalRoundOutcome> {
  const txn = tx as DrizzleDb;
  const betDelta = canonicalDelta(args.betDelta ?? '0');
  const sentRtp = args.wager?.rtp;
  if (typeof sentRtp === 'string' && !isWagerRtp(sentRtp)) {
    throw new GamingInvalidRtpError(sentRtp);
  }
  const winDelta = canonicalDelta(args.winDelta ?? '0');
  const reversedStake = sql`greatest(-(${betDelta}::numeric), 0)`;
  const status = args.isFinal ? ('completed' as const) : ('active' as const);
  const endedNow = sql`statement_timestamp()`;
  const movesMoney = moneyCompare(betDelta, '0') !== 0 || moneyCompare(winDelta, '0') !== 0;
  const deltas = {
    betAmount: sql`${gameRound.betAmount} + ${betDelta}::numeric`,
    winAmount: sql`${gameRound.winAmount} + ${winDelta}::numeric`,
    reversedAmount: sql`${gameRound.reversedAmount} + ${reversedStake}`,
    ...(args.isFinal ? { status, endedAt: sql`coalesce(${gameRound.endedAt}, ${endedNow})` } : {}),
  };
  const ownedByCaller = and(
    eq(gameRound.userId, args.userId),
    eq(gameRound.gameId, args.gameId),
    sql`upper(${gameRound.currency}) = ${args.currency.toUpperCase()}`,
  );
  const returning = {
    id: gameRound.id,
    betAmount: gameRound.betAmount,
    winAmount: gameRound.winAmount,
    wagerProduct: gameRound.wagerProduct,
    rtp: gameRound.rtp,
    announce: sql<boolean>`coalesce(${gameRound.endedAt} = ${endedNow} or (${gameRound.endedAt} is not null and ${movesMoney}), false)`,
  };
  if (args.existingRoundOnly) {
    const [existing] = await txn
      .update(gameRound)
      .set(deltas)
      .where(
        and(
          eq(gameRound.externalRoundId, args.externalRoundId),
          ownedByCaller,
          sql`${gameRound.betAmount} >= ${reversedStake}`,
        ),
      )
      .returning(returning);
    if (!existing) {
      throw new GamingRoundOwnerMismatchError(args.externalRoundId);
    }
    return toOutcome(existing);
  }
  const wager = await resolveStakeWager(txn, args, betDelta);
  const [row] = await txn
    .insert(gameRound)
    .values({
      gameId: args.gameId,
      userId: args.userId,
      currency: args.currency,
      externalRoundId: args.externalRoundId,
      betAmount: betDelta,
      winAmount: winDelta,
      reversedAmount: reversedStake,
      status,
      endedAt: args.isFinal ? endedNow : undefined,
      ...wager,
    })
    .onConflictDoUpdate({
      target: gameRound.externalRoundId,
      targetWhere: sql`${gameRound.externalRoundId} IS NOT NULL`,
      set: {
        ...deltas,
        wagerProduct: sql`coalesce(${gameRound.wagerProduct}, excluded.wager_product)`,
        rtp: sql`coalesce(${gameRound.rtp}, excluded.rtp)`,
      },
      setWhere: ownedByCaller,
    })
    .returning(returning);
  if (!row) {
    throw new GamingRoundOwnerMismatchError(args.externalRoundId);
  }
  return toOutcome(row);
}
