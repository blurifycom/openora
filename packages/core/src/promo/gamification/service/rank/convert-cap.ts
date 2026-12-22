import type { DrizzleTx } from '@openora/core/server';
import type { RankPayoutDeps } from '../shared/deps.js';

export async function convertCap(
  deps: RankPayoutDeps,
  tx: DrizzleTx,
  cap: string | null | undefined,
  from: string,
  to: string,
) {
  if (cap === null || cap === undefined || from === to) {
    return cap;
  }
  const converted = await deps.rates.convert(cap, from, to, tx);
  if (converted === null) {
    throw new Error(`no rate to price a rank reward's stake cap in ${to}`);
  }
  return converted;
}
