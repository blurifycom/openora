import { eq } from 'drizzle-orm';
import {
  type DrizzleTx,
  isPositiveMoney,
  findOneOrThrow,
  createLogger,
} from '@openora/core/server';
import type { User } from '@openora/core/contracts';
import type {
  SportsbookPromotionsConfig,
  SportsbookPromotionFunder,
} from '../../contract/index.js';
import {
  type SportsbookBetRow,
  sportsbookSession,
  sportsbookBet,
  sportsbookBetTransaction,
} from '../../schema/index.js';
import { sportsbookLocks } from '../shared/sportsbook-locks.js';
import { announceBet } from './announce-bet.js';
import { answerStored } from './answer-stored.js';
import { appliedOutcome, betEvent } from './bet.mappers.js';
import { betCurrencyBalance } from './bet-currency-balance.js';
import { checkReserve } from './check-reserve.js';
import { LedgerRefusal, transitionRefused } from './bet.errors.js';
import type { LedgerDeps, ReserveArgs, LedgerResult, WalletMove } from './bet.types.js';
import { debitStake } from './debit-stake.js';
import { findBet, findStored, hasOrigin } from './find-bet.js';
import { requestFingerprint } from './request-fingerprint.js';
import { resolveStake } from './resolve-stake.js';
import { runLedgerTransaction } from './run-ledger-op.js';
import { readConfig } from '../config/read-config.js';

const logger = createLogger('sportsbook');

async function readPromotionUsdRate(deps: LedgerDeps, args: ReserveArgs): Promise<string | null> {
  if (args.promotion?.stake !== 'promotion') {
    return null;
  }
  const { promotions } = await readConfig(deps.config);
  if (promotions.maxPromotionStakeUsd === null) {
    return null;
  }
  const quote = deps.rates ? await deps.rates.getRate(args.currency, 'USD') : null;
  if (!quote || !isPositiveMoney(quote.rate)) {
    logger.warn(
      { currency: args.currency, providerBetId: args.providerBetId },
      'sportsbook: no USD rate for a promotion-paid stake, refusing it under the cap',
    );
    return null;
  }
  return quote.rate;
}

function promotionFunder(
  promotions: Pick<SportsbookPromotionsConfig, 'funder'>,
  type: string,
): SportsbookPromotionFunder {
  return (
    (Object.hasOwn(promotions.funder, type) ? promotions.funder[type] : undefined) ?? 'operator'
  );
}

type Debit = Awaited<ReturnType<typeof debitStake>>;

async function insertBet(
  tx: DrizzleTx,
  {
    args,
    userId,
    offer: { config, offered, live },
  }: { args: ReserveArgs; userId: User['id']; offer: Awaited<ReturnType<typeof checkReserve>> },
) {
  const { promotion } = args;
  const lastLegStartsAt = new Date(
    Math.max(...args.legs.map((leg) => new Date(leg.startsAt).getTime())),
  );
  return findOneOrThrow(
    await tx
      .insert(sportsbookBet)
      .values({
        userId,
        provider: args.provider,
        providerBetId: args.providerBetId,
        sessionId: live.id,
        currency: args.currency,
        currencyDecimals: offered.decimals,
        status: 'reserved',
        stake: args.stake,
        ...resolveStake(args.stake, promotion),
        promotionType: promotion?.type ?? null,
        promotionId: promotion?.id ?? null,
        promotionFunder: promotion ? promotionFunder(config.promotions, promotion.type) : null,
        promotionPotential: promotion?.potentialAmount ?? null,
        potentialPayout: args.potentialPayout,
        legs: args.legs,
        lastLegStartsAt,
      })
      .returning(),
    new Error('sportsbook reserve: bet insert returned no row'),
  );
}

async function takeStake(
  deps: LedgerDeps,
  tx: DrizzleTx,
  bet: SportsbookBetRow,
  args: ReserveArgs,
) {
  if (!isPositiveMoney(bet.cashStake) && !(await deps.walletReader.hasWallet(bet.userId, tx))) {
    throw new LedgerRefusal('insufficient_funds');
  }
  const debit = isPositiveMoney(bet.cashStake) ? await debitStake(deps, tx, bet, args) : null;
  return { debit, balance: debit ? debit.newBalance : await betCurrencyBalance(deps, tx, bet) };
}

async function recordReserve(
  tx: DrizzleTx,
  {
    args,
    bet,
    fingerprint,
    debit,
    balance,
  }: {
    args: ReserveArgs;
    bet: SportsbookBetRow;
    fingerprint: string;
    debit: Debit | null;
    balance: string;
  },
) {
  await tx.insert(sportsbookBetTransaction).values({
    provider: args.provider,
    providerTxId: args.providerTxId,
    providerBetId: args.providerBetId,
    betId: bet.id,
    userId: bet.userId,
    kind: 'reserve',
    amount: bet.cashStake,
    potentialPayout: args.potentialPayout,
    legs: args.legs,
    promotionPotential: bet.promotionPotential,
    betVersion: bet.version,
    fingerprint,
    walletTransactionIds: debit ? [debit.transactionId] : [],
    balanceAfter: balance,
    currency: bet.currency,
  });
}

function reserveMoves(bet: SportsbookBetRow, debit: Debit | null): WalletMove[] {
  if (!debit) {
    return [];
  }
  return [
    {
      transactionId: debit.transactionId,
      amount: bet.cashStake,
      currency: bet.currency,
      type: 'bet',
      direction: 'debit',
    },
    ...(debit.wagerTrackingCredits ?? []).map(
      (credit): WalletMove => ({ ...credit, type: 'cashback', direction: 'credit' }),
    ),
  ];
}

export async function reserveOnce(deps: LedgerDeps, args: ReserveArgs): Promise<LedgerResult> {
  const db = deps.drizzle.db;
  const [session] = await db
    .select()
    .from(sportsbookSession)
    .where(eq(sportsbookSession.id, args.sessionId));
  const fingerprint = requestFingerprint({
    kind: 'reserve',
    provider: args.provider,
    providerBetId: args.providerBetId,
    userId: session?.userId ?? null,
    amount: args.stake,
    currency: args.currency,
    potentialPayout: args.potentialPayout,
    legs: args.legs,
    promotion: args.promotion,
  });
  const stored = await findStored(db, args);
  if (stored) {
    return answerStored(stored, fingerprint, 'reserve');
  }
  if (!session) {
    throw new LedgerRefusal('session_invalid');
  }
  const userId = session.userId;
  const promotionUsdRate = await readPromotionUsdRate(deps, args);

  return runLedgerTransaction(deps, db, async (tx) => {
    await sportsbookLocks.lockConfig(tx, 'shared');
    await sportsbookLocks.lockPlayer(tx, userId);
    const again = await findStored(tx, args);
    if (again) {
      return answerStored(again, fingerprint, 'reserve');
    }
    const existing = await findBet(tx, args);
    if (existing) {
      throw transitionRefused(args, 'reserve', existing);
    }
    if (await hasOrigin(tx, args)) {
      throw new LedgerRefusal('illegal_transition');
    }
    const offer = await checkReserve(deps, tx, { args, userId, promotionUsdRate });
    const bet = await insertBet(tx, { args, userId, offer });
    const { debit, balance } = await takeStake(deps, tx, bet, args);
    await recordReserve(tx, { args, bet, fingerprint, debit, balance });
    const { promotion } = args;
    const moves = reserveMoves(bet, debit);
    return {
      outcome: appliedOutcome(bet, balance),
      userId,
      moves,
      announce: (playerId) =>
        announceBet(
          deps,
          tx,
          {
            topic: 'sportsbook.bet.placed',
            payload: {
              ...betEvent({ bet: bet, providerTxId: args.providerTxId, playerId }),
              stake: bet.stake,
              ...(promotion ? { promotion } : {}),
            },
          },
          undefined,
        ),
    };
  });
}
