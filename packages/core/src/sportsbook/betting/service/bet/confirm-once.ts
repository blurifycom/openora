import { eq, and } from 'drizzle-orm';
import type { DrizzleTx } from '@openora/core/server';
import {
  type SportsbookBetRow,
  sportsbookBet,
  sportsbookBetTransaction,
} from '../../schema/index.js';
import { sportsbookLocks } from '../shared/sportsbook-locks.js';
import { announceBet } from './announce-bet.js';
import { answerStored } from './answer-stored.js';
import { appliedOutcome, betEvent } from './bet.mappers.js';
import { betCurrencyBalance } from './bet-currency-balance.js';
import type { LedgerDeps, ConfirmArgs, StepHook, LedgerResult } from './bet.types.js';
import { findBet, findStored } from './find-bet.js';
import { explainMissingBet } from './explain-missing-bet.js';
import { invalidAmount, transitionRefused } from './bet.errors.js';
import { invalidTerms } from './is-valid-settlement.js';
import { requestFingerprint } from './request-fingerprint.js';
import { runLedgerTransaction } from './run-ledger-op.js';

function checkConfirmedTerms(current: SportsbookBetRow, args: ConfirmArgs) {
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
}

async function markAccepted(tx: DrizzleTx, current: SportsbookBetRow, args: ConfirmArgs) {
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
  return accepted;
}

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
    throw await explainMissingBet(db, args, 'confirm');
  }

  return runLedgerTransaction(deps, db, async (tx) => {
    await sportsbookLocks.lockPlayer(tx, bet.userId);
    const again = await findStored(tx, args);
    if (again) {
      return answerStored(again, fingerprint, 'confirm');
    }
    const [current] = await tx.select().from(sportsbookBet).where(eq(sportsbookBet.id, bet.id));
    if (current?.status !== 'reserved') {
      throw transitionRefused(args, 'confirm', current ?? bet);
    }
    checkConfirmedTerms(current, args);
    const accepted = await markAccepted(tx, current, args);
    const balance = await betCurrencyBalance(deps, tx, accepted);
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
      outcome: appliedOutcome(accepted, balance),
      userId: accepted.userId,
      announce: (playerId) =>
        announceBet(
          deps,
          tx,
          {
            topic: 'sportsbook.bet.accepted',
            payload: {
              ...betEvent({ bet: accepted, providerTxId: args.providerTxId, playerId }),
              potentialPayout: accepted.potentialPayout,
              ...(args.legs === undefined ? {} : { legs: args.legs }),
              ...(args.promotionPotential === undefined
                ? {}
                : { promotionPotential: args.promotionPotential }),
            },
          },
          step,
        ),
    };
  });
}
