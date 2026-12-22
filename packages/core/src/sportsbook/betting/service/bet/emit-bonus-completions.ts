import type { BonusCompletion } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import type { LedgerDeps } from './bet.types.js';

export async function emitBonusCompletions(
  { events }: Pick<LedgerDeps, 'events'>,
  tx: DrizzleTx,
  { userId, currency }: Pick<SportsbookBetRow, 'userId' | 'currency'>,
  completed: readonly BonusCompletion[] = [],
) {
  for (const { grantId, convertedAmount } of completed) {
    await events.emitInTransaction(tx, 'promo.bonus.completed', {
      userId,
      grantId,
      currency,
      convertedAmount,
    });
  }
}
