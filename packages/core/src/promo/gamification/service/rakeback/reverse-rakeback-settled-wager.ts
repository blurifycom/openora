import { and, eq } from 'drizzle-orm';
import type { WagerReversalArgs } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { promoRakebackAccrual } from '../../schema/index.js';
import type { RakebackDeps } from './rakeback.types.js';
import { roundMatch } from './round-match.js';

export async function reverseRakebackSettledWager(
  deps: RakebackDeps,
  tx: DrizzleTx,
  args: WagerReversalArgs,
): Promise<void> {
  const paid = await tx
    .select({
      id: promoRakebackAccrual.id,
      amount: promoRakebackAccrual.amount,
      claimId: promoRakebackAccrual.claimId,
    })
    .from(promoRakebackAccrual)
    .where(
      and(
        ...roundMatch(args.userId, args.currency, args.round),
        eq(promoRakebackAccrual.status, 'claimed'),
      ),
    );
  await deps.audit.recordManyInTransaction(
    tx,
    paid.map((row) => ({
      actorType: 'system' as const,
      action: 'promo.rakeback.kept_on_void',
      resourceType: 'promo_rakeback_accrual',
      resourceId: row.id,
      after: {
        userId: args.userId,
        providerName: args.round.providerName,
        externalRoundId: args.round.externalRoundId,
        currency: args.currency,
        amount: row.amount,
        claimId: row.claimId,
      },
    })),
  );
}
