import { and, inArray } from 'drizzle-orm';
import type { SettledWagerArgs, WagerTrackingWalletCredit } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { promoRakebackAccrual } from '../../schema/index.js';
import type { RakebackDeps } from './rakeback.types.js';
import { payRakeback } from './pay-rakeback.js';
import { roundMatch } from './round-match.js';

const SETTLED_PROVIDER_NAME = 'rakeback-settled';

export async function recordRakebackSettledWager(
  deps: RakebackDeps,
  tx: DrizzleTx,
  args: SettledWagerArgs,
): Promise<WagerTrackingWalletCredit[]> {
  const counted = await tx
    .select({ id: promoRakebackAccrual.id })
    .from(promoRakebackAccrual)
    .where(
      and(
        ...roundMatch(args.userId, args.currency, args.round),
        inArray(promoRakebackAccrual.status, ['accrued', 'claimed', 'voided']),
      ),
    )
    .limit(1)
    .for('update');
  if (counted.length > 0) {
    return [];
  }
  return payRakeback(deps, tx, args, {
    providerName: SETTLED_PROVIDER_NAME,
    providerRefId: `${args.round.providerName}:${args.round.externalRoundId}`,
  });
}
