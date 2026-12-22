import { and, inArray, gt, desc, eq } from 'drizzle-orm';
import type { WagerReversalArgs } from '@openora/core/contracts';
import {
  type DrizzleTx,
  moneyCompare,
  MONEY_ZERO,
  moneySubtract,
  moneyAdd,
  foldAsync,
} from '@openora/core/server';
import { promoRakebackAccrual } from '../../schema/index.js';
import { roundReversal } from '../shared/round-reversal.js';
import { roundMatch } from './round-match.js';

export async function reverseRakebackWager(tx: DrizzleTx, args: WagerReversalArgs): Promise<void> {
  if (moneyCompare(args.realAmount, MONEY_ZERO) <= 0) {
    return;
  }
  const rows = await tx
    .select({
      id: promoRakebackAccrual.id,
      status: promoRakebackAccrual.status,
      stake: promoRakebackAccrual.stake,
      rolledBackStake: promoRakebackAccrual.rolledBackStake,
      amount: promoRakebackAccrual.amount,
    })
    .from(promoRakebackAccrual)
    .where(
      and(
        ...roundMatch(args.userId, args.currency, args.round),
        inArray(promoRakebackAccrual.status, ['accrued', 'claimed', 'voided']),
        gt(promoRakebackAccrual.stake, promoRakebackAccrual.rolledBackStake),
      ),
    )
    .orderBy(desc(promoRakebackAccrual.createdAt), desc(promoRakebackAccrual.id))
    .for('update');

  await foldAsync(rows, {
    seed: args.realAmount,
    until: (remaining) => moneyCompare(remaining, MONEY_ZERO) <= 0,
    step: async (remaining, row) => {
      const standing = moneySubtract(row.stake, row.rolledBackStake);
      const reversed = roundReversal({ stake: standing, wagered: row.amount }, remaining);
      const amount = moneySubtract(row.amount, reversed.wagered);
      await tx
        .update(promoRakebackAccrual)
        .set(
          row.status !== 'accrued'
            ? { rolledBackStake: moneyAdd(row.rolledBackStake, reversed.stake) }
            : moneyCompare(amount, MONEY_ZERO) <= 0
              ? { status: 'reversed', settledAt: new Date() }
              : { stake: moneySubtract(row.stake, reversed.stake), amount },
        )
        .where(eq(promoRakebackAccrual.id, row.id));
      return moneySubtract(remaining, reversed.stake);
    },
  });
}
