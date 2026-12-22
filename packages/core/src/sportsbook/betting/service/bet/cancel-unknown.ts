import { sportsbookBetTransaction } from '../../schema/index.js';
import { locks } from '../shared/locks.js';
import { answerStored } from './answer-stored.js';
import type { LedgerDeps, CancelArgs, LedgerResult } from './bet.types.js';
import { findBet } from './find-bet.js';
import { findStored } from './find-stored.js';
import { hasOrigin } from './has-origin.js';
import { requestFingerprint } from './request-fingerprint.js';
import { transitionRefused } from './transition-refused.js';

export async function cancelUnknown(
  deps: LedgerDeps,
  args: CancelArgs,
): Promise<LedgerResult | 'bet_appeared'> {
  const db = deps.drizzle.db;
  const fingerprint = requestFingerprint({
    kind: 'cancel',
    provider: args.provider,
    providerBetId: args.providerBetId,
    userId: null,
    cancelReason: args.reason,
  });
  const stored = await findStored(db, args);
  if (stored) {
    return answerStored(stored, fingerprint, 'cancel');
  }

  return db.transaction(async (tx) => {
    await locks.lockBet(tx, args.provider, args.providerBetId);
    const again = await findStored(tx, args);
    if (again) {
      return answerStored(again, fingerprint, 'cancel');
    }
    if (await findBet(tx, args)) {
      return 'bet_appeared';
    }
    if (await hasOrigin(tx, args)) {
      throw transitionRefused(args, 'cancel', undefined);
    }
    await tx.insert(sportsbookBetTransaction).values({
      provider: args.provider,
      providerTxId: args.providerTxId,
      providerBetId: args.providerBetId,
      kind: 'cancel',
      fingerprint,
      cancelReason: args.reason,
    });
    return {
      outcome: {
        status: 'applied',
        betId: null,
        betStatus: null,
        betVersion: null,
        balance: null,
        currency: null,
      },
    };
  });
}
