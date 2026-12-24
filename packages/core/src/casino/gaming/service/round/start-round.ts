import { randomUUID } from 'node:crypto';
import { type User, isPlayRefused, RgLimitExceededError } from '@openora/core/contracts';
import { type DrizzleTx, findOneOrThrow } from '@openora/core/server';
import { type Game, gameRound } from '../../schema/index.js';
import { getGame } from '../catalog/get-game.js';
import { assertLedgerGame } from '../shared/apply-ledger-games.js';
import type { GamingDeps } from '../shared/deps.js';
import { INTERNAL_ROUND_PROVIDER } from './internal-round-provider.js';
import { launchStakedRound } from './launch-staked-round.js';
import {
  RgRestrictedError,
  GameGeoRestrictedError,
  InsufficientBalanceError,
  StakeNotDebitedError,
  GameRoundNotFoundError,
} from './round.errors.js';

const INTERNAL_ROUND_PRODUCT = 'casino';

async function assertMayStartRound(
  deps: GamingDeps,
  {
    userId,
    gameId,
    currency,
    betAmount,
    ipAddress,
  }: {
    userId: User['id'];
    gameId: Game['id'];
    currency: string;
    betAmount: string;
    ipAddress: string | null;
  },
) {
  await getGame(deps, gameId, { activeOnly: true });

  if (await isPlayRefused(deps.playEligibility, userId)) {
    throw new RgRestrictedError();
  }
  const decision = await deps.rgLimits?.checkWager(deps.drizzle.db, userId, betAmount, currency);
  if (decision && !decision.allowed) {
    throw new RgLimitExceededError('wager_limit_exceeded', decision);
  }

  const geoDecision = await deps.gameGeoCheck?.checkGame({
    gameId,
    ipAddress,
  });
  if (geoDecision && !geoDecision.allowed) {
    throw new GameGeoRestrictedError(geoDecision);
  }
}

async function emitStakeMovements(
  deps: GamingDeps,
  tx: DrizzleTx,
  {
    userId,
    playerId,
    betAmount,
    currency,
    outcome,
  }: {
    userId: User['id'];
    playerId: Awaited<ReturnType<GamingDeps['identityReader']['getPlayerIdByUserIdSafe']>>;
    betAmount: string;
    currency: string;
    outcome: Extract<Awaited<ReturnType<GamingDeps['walletCommands']['debit']>>, { moved: true }>;
  },
) {
  await deps.events.emitInTransaction(tx, 'wallet.balance.changed', {
    userId,
    playerId,
    amount: betAmount,
    currency,
    transactionId: outcome.transactionId,
    type: 'bet',
    direction: 'debit',
  });
  for (const credit of outcome.wagerTrackingCredits ?? []) {
    await deps.events.emitInTransaction(tx, 'wallet.balance.changed', {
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

export async function startRound(
  deps: GamingDeps,
  {
    userId,
    gameId,
    currency,
    betAmount,
    ipAddress = null,
  }: {
    userId: User['id'];
    gameId: Game['id'];
    currency: string;
    betAmount: string;
    ipAddress?: string | null;
  },
) {
  await assertMayStartRound(deps, { userId, gameId, currency, betAmount, ipAddress });

  const roundId = randomUUID();
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);

  const round = await deps.drizzle.db.transaction(async (tx) => {
    const { rtp } = await assertLedgerGame(tx, gameId);
    const outcome = await deps.walletCommands.debit(tx, {
      userId,
      amount: betAmount,
      currency,
      type: 'bet',
      context: {
        provider: INTERNAL_ROUND_PROVIDER,
        product: INTERNAL_ROUND_PRODUCT,
        gameId,
        ...(rtp === null ? {} : { rtp }),
      },
      providerRef: {
        providerName: INTERNAL_ROUND_PROVIDER,
        providerRefId: `bet:${roundId}`,
        externalRoundId: roundId,
      },
    });
    if (!outcome.ok) {
      throw new InsufficientBalanceError(outcome.available, betAmount);
    }
    if (!outcome.moved) {
      throw new StakeNotDebitedError(roundId);
    }
    const insertedRound = findOneOrThrow(
      await tx
        .insert(gameRound)
        .values({
          id: roundId,
          gameId,
          userId,
          currency,
          betAmount,
          status: 'active',
          wagerProduct: INTERNAL_ROUND_PRODUCT,
          rtp,
          stakeTransactionId: outcome.transactionId,
        })
        .returning(),
      new GameRoundNotFoundError(gameId),
    );
    await emitStakeMovements(deps, tx, { userId, playerId, betAmount, currency, outcome });
    await deps.events.emitInTransaction(tx, 'gaming.round.started', {
      roundId,
      gameId,
      userId,
      playerId,
      currency,
    });
    return { ...insertedRound, stakeTransactionId: outcome.transactionId };
  });

  const { launchUrl, token } = await launchStakedRound(deps, round);

  return { roundId: round.id, launchUrl, token };
}
