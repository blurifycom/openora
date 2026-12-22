import type { DrizzleTx } from '@openora/core/server';
import { type PromoRankConfig, promoRankConfig } from '../../schema/index.js';

export async function readPayoutAnchors(
  tx: DrizzleTx,
): Promise<PromoRankConfig['payoutAnchors'] | null> {
  const [config] = await tx
    .select({ payoutAnchors: promoRankConfig.payoutAnchors })
    .from(promoRankConfig);
  return config?.payoutAnchors ?? null;
}
