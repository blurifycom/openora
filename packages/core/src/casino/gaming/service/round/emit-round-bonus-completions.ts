import type { BonusCompletion, User } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { GamingDeps } from '../shared/deps.js';

export async function emitRoundBonusCompletions(
  { events }: Pick<GamingDeps, 'events'>,
  tx: DrizzleTx,
  { userId, currency }: { userId: User['id']; currency: string },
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
