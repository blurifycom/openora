import { eq } from 'drizzle-orm';
import { isPositiveMoney, moneyCompare, moneyDivide, findOneOrThrow } from '@openora/core/server';
import type {
  SportsbookPromotionsConfig,
  SportsbookPromotionFunder,
} from '../../contract/index.js';
import { sportsbookSession, sportsbookBet, sportsbookBetTransaction } from '../../schema/index.js';
import { readConfig } from '../config/read-config.js';
import { locks } from '../shared/locks.js';
import { isPlayerRestricted } from '../shared/is-player-restricted.js';
import { isLiveSession } from '../shared/is-live-session.js';
import { announceBet } from './announce-bet.js';
import { answerStored } from './answer-stored.js';
import { applied } from './applied.js';
import { balanceOf } from './balance-of.js';
import { betEvent } from './bet-event.js';
import { LedgerRefusal } from './bet.errors.js';
import type { LedgerDeps, ReserveArgs, LedgerResult, WalletMove } from './bet.types.js';
import { debitStake } from './debit-stake.js';
import { findBet } from './find-bet.js';
import { findStored } from './find-stored.js';
import { fitsDecimals } from './fits-decimals.js';
import { hasOrigin } from './has-origin.js';
import { invalidAmount } from './invalid-amount.js';
import { isValidPotentialPayout, isValidPromotionPotential } from './is-valid-potential-payout.js';
import { readPromotionUsdRate } from './read-promotion-usd-rate.js';
import { requestFingerprint } from './request-fingerprint.js';
import { resolveStake } from './resolve-stake.js';
import { runLedgerTransaction } from './run-ledger-transaction.js';
import { transitionRefused } from './transition-refused.js';

function promotionFunder(
  promotions: Pick<SportsbookPromotionsConfig, 'funder'>,
  type: string,
): SportsbookPromotionFunder {
  return (
    (Object.hasOwn(promotions.funder, type) ? promotions.funder[type] : undefined) ?? 'operator'
  );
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
    await locks.lockConfig(tx, 'shared');
    await locks.lockPlayer(tx, userId);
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
    const config = await readConfig(deps.config, tx);
    const offered = config.currencies.find((c) => c.currency === args.currency);
    if (!config.enabled || config.suspended) {
      throw new LedgerRefusal('suspended');
    }
    if (!offered) {
      throw new LedgerRefusal('currency_not_offered');
    }
    const [live] = await tx
      .select()
      .from(sportsbookSession)
      .where(eq(sportsbookSession.id, args.sessionId));
    if (
      !isLiveSession(live, args.provider) ||
      live.currency !== args.currency ||
      config.blockedCountries.includes(live.countryCode)
    ) {
      throw new LedgerRefusal('session_invalid');
    }
    if (
      !isPositiveMoney(args.stake) ||
      !fitsDecimals(args.stake, offered.decimals) ||
      !isValidPotentialPayout(
        args.potentialPayout,
        resolveStake(args.stake, args.promotion).cashStake,
        offered.decimals,
      ) ||
      (args.promotion?.potentialAmount !== undefined &&
        !isValidPromotionPotential(
          args.promotion.potentialAmount,
          args.potentialPayout,
          offered.decimals,
        ))
    ) {
      throw invalidAmount(
        args,
        {
          providerBetId: args.providerBetId,
          currency: args.currency,
          stake: args.stake,
          potentialPayout: args.potentialPayout,
          potentialAmount: args.promotion?.potentialAmount ?? null,
          decimals: offered.decimals,
        },
        { userId },
      );
    }
    const { promotion } = args;
    const promotionCap = config.promotions.maxPromotionStakeUsd;
    if (
      promotion &&
      (!config.promotions.enabled ||
        (promotion.stake === 'promotion' &&
          promotionCap !== null &&
          (promotionUsdRate === null ||
            moneyCompare(args.stake, moneyDivide(promotionCap, promotionUsdRate)) > 0)))
    ) {
      throw new LedgerRefusal('promotion_not_allowed');
    }
    const refusal = await deps.playEligibility.checkPlay(userId, tx);
    if (refusal) {
      throw new LedgerRefusal(refusal);
    }
    if (await isPlayerRestricted(tx, userId)) {
      throw new LedgerRefusal('sportsbook_restricted');
    }

    const lastLegStartsAt = new Date(
      Math.max(...args.legs.map((leg) => new Date(leg.startsAt).getTime())),
    );
    const bet = findOneOrThrow(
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

    if (!isPositiveMoney(bet.cashStake) && !(await deps.walletReader.hasWallet(userId, tx))) {
      throw new LedgerRefusal('insufficient_funds');
    }
    const debit = isPositiveMoney(bet.cashStake) ? await debitStake(deps, tx, bet, args) : null;
    const balance = debit ? debit.newBalance : await balanceOf(deps, tx, bet);

    await tx.insert(sportsbookBetTransaction).values({
      provider: args.provider,
      providerTxId: args.providerTxId,
      providerBetId: args.providerBetId,
      betId: bet.id,
      userId,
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

    const moves: WalletMove[] = debit
      ? [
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
        ]
      : [];
    return {
      outcome: applied(bet, balance),
      userId,
      moves,
      announce: (playerId) =>
        announceBet(
          deps,
          tx,
          'sportsbook.bet.placed',
          {
            ...betEvent({ bet: bet, providerTxId: args.providerTxId, playerId }),
            stake: bet.stake,
            ...(promotion ? { promotion } : {}),
          },
          undefined,
        ),
    };
  });
}
