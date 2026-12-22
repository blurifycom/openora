import { eq, and } from 'drizzle-orm';
import { sportsbookBet, sportsbookBetTransaction } from '../../schema/index.js';
import { locks } from '../shared/locks.js';
import { announceBet } from './announce-bet.js';
import { answerStored } from './answer-stored.js';
import { applied } from './applied.js';
import { balanceOf } from './balance-of.js';
import { betEvent } from './bet-event.js';
import { LedgerRefusal } from './bet.errors.js';
import type { LedgerDeps, ConfirmArgs, StepHook, LedgerResult } from './bet.types.js';
import { findBet } from './find-bet.js';
import { findStored } from './find-stored.js';
import { hasOrigin } from './has-origin.js';
import { invalidAmount } from './invalid-amount.js';
import { invalidTerms } from './invalid-terms.js';
import { requestFingerprint } from './request-fingerprint.js';
import { runLedgerTransaction } from './run-ledger-transaction.js';
import { transitionRefused } from './transition-refused.js';

export async function confirmOnce(
  deps: LedgerDeps,
  args: ConfirmArgs,
  step?: StepHook,
): Promise<LedgerResult> {
  const db = deps.drizzle.db;
  const bet = await findBet(db, args);
  const fingerprint = requestFingerprint({
    kind: 'confirm',
    provider: args.provider,
    providerBetId: args.providerBetId,
    userId: bet?.userId ?? null,
    potentialPayout: args.potentialPayout,
    legs: args.legs,
    promotionPotential: args.promotionPotential,
  });
  const stored = await findStored(db, args);
  if (stored) {
    return answerStored(stored, fingerprint, 'confirm');
  }
  if (!bet) {
    throw (await hasOrigin(db, args))
      ? transitionRefused(args, 'confirm', undefined)
      : new LedgerRefusal('bet_not_found');
  }

  return runLedgerTransaction(deps, db, async (tx) => {
    await locks.lockPlayer(tx, bet.userId);
    const again = await findStored(tx, args);
    if (again) {
      return answerStored(again, fingerprint, 'confirm');
    }
    const [current] = await tx.select().from(sportsbookBet).where(eq(sportsbookBet.id, bet.id));
    if (current?.status !== 'reserved') {
      throw transitionRefused(args, 'confirm', current ?? bet);
    }
    const invalid = invalidTerms(current, args);
    if (invalid.length > 0) {
      throw invalidAmount(
        args,
        {
          providerBetId: args.providerBetId,
          fields: invalid,
          stake: current.stake,
          potentialPayout: args.potentialPayout ?? null,
          promotionPotential: args.promotionPotential ?? null,
          decimals: current.currencyDecimals,
        },
        { betId: current.id, userId: current.userId },
      );
    }
    const [accepted] = await tx
      .update(sportsbookBet)
      .set({
        status: 'accepted',
        acceptedAt: new Date(),
        ...(args.potentialPayout === undefined ? {} : { potentialPayout: args.potentialPayout }),
        ...(args.legs === undefined ? {} : { legs: args.legs }),
        ...(args.promotionPotential === undefined
          ? {}
          : { promotionPotential: args.promotionPotential }),
      })
      .where(and(eq(sportsbookBet.id, current.id), eq(sportsbookBet.status, 'reserved')))
      .returning();
    if (!accepted) {
      throw transitionRefused(args, 'confirm', current);
    }
    const balance = await balanceOf(deps, tx, accepted);
    await tx.insert(sportsbookBetTransaction).values({
      provider: args.provider,
      providerTxId: args.providerTxId,
      providerBetId: args.providerBetId,
      betId: accepted.id,
      userId: accepted.userId,
      kind: 'confirm',
      potentialPayout: args.potentialPayout ?? null,
      legs: args.legs ?? null,
      promotionPotential: args.promotionPotential ?? null,
      betVersion: accepted.version,
      fingerprint,
      balanceAfter: balance,
      currency: accepted.currency,
    });
    await step?.(tx, accepted);
    return {
      outcome: applied(accepted, balance),
      userId: accepted.userId,
      announce: (playerId) =>
        announceBet(
          deps,
          tx,
          'sportsbook.bet.accepted',
          {
            ...betEvent({ bet: accepted, providerTxId: args.providerTxId, playerId }),
            potentialPayout: accepted.potentialPayout,
            ...(args.legs === undefined ? {} : { legs: args.legs }),
            ...(args.promotionPotential === undefined
              ? {}
              : { promotionPotential: args.promotionPotential }),
          },
          step,
        ),
    };
  });
}
