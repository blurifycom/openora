import type { WagerTrackingArgs, WagerTrackingWalletCredit } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { RakebackDeps } from './rakeback.types.js';
import { SETTLED_PRODUCT } from '../shared/settled-product.js';
import { payRakeback } from './pay-rakeback.js';

export async function recordRakebackWager(
  deps: RakebackDeps,
  tx: DrizzleTx,
  args: WagerTrackingArgs,
): Promise<WagerTrackingWalletCredit[]> {
  if (args.context.product === SETTLED_PRODUCT) {
    return [];
  }
  return payRakeback(deps, tx, args, undefined);
}
