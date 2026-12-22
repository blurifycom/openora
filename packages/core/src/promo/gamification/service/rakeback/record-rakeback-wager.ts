import type { WagerTrackingArgs, WagerTrackingWalletCredit } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { RakebackDeps } from './rakeback.types.js';
import { payRakeback } from './pay-rakeback.js';

const SETTLED_PRODUCT = 'sportsbook';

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
